import { describe, expect, it } from "vitest";

import type { SessionAnswer } from "../server/relay";
import type { Session } from "../server/sessions";
import {
  runReceipts,
  serveReceipts,
  type FromWorker,
  type ReceiptApi,
  type ReceiptJob,
  type Scheduler,
  type ToWorker,
} from "./receipts";

const MINUTE = 60_000;
const LOCK = "5b".repeat(32);
const START = 1_800_000_000_000;

/**
 * Virtual time with two kinds of timers, as a browser has them for a tab in
 * the background: the page's own are held back and fire together once a
 * minute, a worker's fire when they are due.
 */
class Sim {
  time = START;
  private timers: { at: number; run: () => void; id: number }[] = [];
  private nextId = 1;

  scheduler(throttleMs?: number, clockOffset = 0): Scheduler {
    return {
      now: () => this.time + clockOffset,
      setTimeout: (run, ms) => {
        const due = this.time + Math.max(0, ms);
        const at = throttleMs === undefined ? due : Math.ceil(due / throttleMs) * throttleMs;
        const id = this.nextId++;
        this.timers.push({ at, run, id });
        return id;
      },
      clearTimeout: (id) => {
        this.timers = this.timers.filter((timer) => timer.id !== id);
      },
    };
  }

  /** Let time pass, running what comes due and everything that follows from it. */
  async run(ms: number): Promise<void> {
    const until = this.time + ms;
    for (;;) {
      const next = this.timers.filter((timer) => timer.at <= until).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (next === undefined) break;
      this.timers = this.timers.filter((timer) => timer !== next);
      this.time = Math.max(this.time, next.at);
      next.run();
      await settle();
    }
    this.time = until;
    await settle();
  }
}

const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

/** The backend, as far as receipts go. It keeps its own clock: the simulation's. */
class Backend implements ReceiptApi {
  session: Session;
  receipts: { minutes: number; at: number; signature: string }[] = [];
  ends: { at: number; signature: string }[] = [];
  polls = 0;
  /** How many of the polls asked the backend to look for the settlement. */
  settlementChecks = 0;
  failing = 0;

  constructor(
    private sim: Sim,
    overrides: Partial<Session> = {},
  ) {
    this.session = {
      lockTxHash: LOCK,
      outputIndex: 0,
      listingId: "pc-1",
      buyer: "addr_test1buyer",
      sessionVk: "aa".repeat(32),
      pricePerMinute: 200_000,
      maxMinutes: 10,
      lockedLovelace: 2_000_000,
      deadline: START + 86_400_000,
      status: "active",
      startedAt: START,
      pairedAt: START,
      endedAt: null,
      settledBy: null,
      minutes: 0,
      ...overrides,
    };
  }

  answer(): SessionAnswer {
    return { session: { ...this.session }, events: [], pinSubmittedAt: null, rating: null, rateable: false, now: this.sim.time };
  }

  async fetchSession(_lockTxHash?: string, checkSettlement?: boolean): Promise<SessionAnswer> {
    this.polls++;
    if (checkSettlement) this.settlementChecks++;
    return this.answer();
  }

  async postReceipt(_lock: string, minutes: number, signature: string): Promise<SessionAnswer> {
    if (this.failing > 0) {
      this.failing--;
      throw new Error("The server answered 502");
    }
    if (this.session.status !== "active") throw new Error("This session is over and takes no more receipts");
    const elapsed = Math.floor((this.sim.time - (this.session.pairedAt ?? Infinity)) / MINUTE);
    if (minutes > elapsed) throw new Error(`Minute ${minutes} is not over yet`);
    if (minutes > this.session.minutes) {
      this.session.minutes = minutes;
      this.receipts.push({ minutes, at: this.sim.time, signature });
    }
    return this.answer();
  }

  async endSession(_lock: string, signature: string): Promise<SessionAnswer> {
    this.ends.push({ at: this.sim.time, signature });
    this.session.status = "ended";
    this.session.endedAt = this.sim.time;
    return this.answer();
  }

  /** How late each receipt came, in ms after the end of its minute. */
  lateness(): number[] {
    return this.receipts.map(({ minutes, at }) => at - (this.session.pairedAt! + minutes * MINUTE));
  }
}

const sign = (secretKey: string, receipt: { escrowRef: { txHash: string }; minutes: number }) =>
  `signed:${secretKey}:${receipt.escrowRef.txHash}:${receipt.minutes}`;

const job = (overrides: Partial<ReceiptJob> = {}): ReceiptJob => ({
  lockTxHash: LOCK,
  minuteMs: MINUTE,
  secretKey: "secret",
  endSignature: "end-signature",
  ...overrides,
});

/** A page whose tab is in the background, with the worker it started. */
function hiddenTab(sim: Sim, backend: Backend, starting: ReceiptJob) {
  const page = sim.scheduler(MINUTE);
  const pageTicks: number[] = [];
  const received: FromWorker[] = [];
  // The page's own timer, held back: this is what used to send the receipts.
  const tick = () => {
    pageTicks.push(sim.time);
    page.setTimeout(tick, 250);
  };
  page.setTimeout(tick, 250);

  const scope = {
    onmessage: null as ((event: { data: ToWorker }) => void) | null,
    postMessage: (message: FromWorker) => void received.push(message),
  };
  serveReceipts(scope, { scheduler: sim.scheduler(), api: backend, sign });
  scope.onmessage!({ data: { type: "start", job: starting } });
  return { pageTicks, received, send: (message: ToWorker) => scope.onmessage!({ data: message }) };
}

describe("receipts from a tab in the background", () => {
  it("are all delivered within a second of their minute, though the page's timers fire once a minute", async () => {
    const sim = new Sim();
    const backend = new Backend(sim, { pairedAt: START + 20_000 });
    const tab = hiddenTab(sim, backend, job({ initial: backend.answer() }));

    await sim.run(10 * MINUTE + 25_000);

    expect(backend.receipts.map((receipt) => receipt.minutes)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(Math.max(...backend.lateness())).toBeLessThanOrEqual(1_000);
    expect(backend.receipts[0]!.signature).toBe(`signed:secret:${LOCK}:1`);
    // The page itself was as slow as a background tab is.
    expect(tab.pageTicks.length).toBeLessThanOrEqual(11);
    // It still heard of every receipt.
    const seen = tab.received.flatMap((message) => (message.type === "answer" ? [message.answer.session.minutes] : []));
    expect(new Set(seen)).toEqual(new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]));
  });

  it("would come too late from the page's own timers", async () => {
    // The loop as it ran before, on the page: the first receipt is due at
    // 1:20 and leaves at 2:00, later than an agent with 30 s of patience took.
    const sim = new Sim();
    const backend = new Backend(sim, { pairedAt: START + 20_000 });
    runReceipts(job({ initial: backend.answer() }), { scheduler: sim.scheduler(MINUTE), api: backend, sign }, {
      answer: () => undefined,
      problem: () => undefined,
    });

    await sim.run(3 * MINUTE);

    expect(backend.lateness()[0]).toBe(40_000);
  });

  it("start by themselves when the stream does, with no word from the page", async () => {
    const sim = new Sim();
    const backend = new Backend(sim, { pairedAt: null });
    hiddenTab(sim, backend, job({ initial: backend.answer() }));

    await sim.run(90_000);
    expect(backend.receipts).toEqual([]);
    backend.session.pairedAt = sim.time;
    await sim.run(2 * MINUTE + 5_000);

    expect(backend.receipts.map((receipt) => receipt.minutes)).toEqual([1, 2]);
    // The pairing is noticed by the worker's own look every three seconds.
    expect(Math.max(...backend.lateness())).toBeLessThanOrEqual(1_000);
  });

  it("end the session when the rented time is used up", async () => {
    const sim = new Sim();
    const backend = new Backend(sim, { maxMinutes: 2 });
    hiddenTab(sim, backend, job({ initial: backend.answer() }));

    await sim.run(2 * MINUTE + 2_000);

    expect(backend.receipts.map((receipt) => receipt.minutes)).toEqual([1, 2]);
    expect(backend.ends).toHaveLength(1);
    expect(backend.ends[0]!.signature).toBe("end-signature");
    expect(backend.ends[0]!.at - START).toBeLessThanOrEqual(2 * MINUTE + 1_000);
  });
});

describe("the receipt loop", () => {
  const start = (sim: Sim, backend: Backend, starting: ReceiptJob, scheduler = sim.scheduler()) => {
    const answers: SessionAnswer[] = [];
    const problems: (string | undefined)[] = [];
    const loop = runReceipts(starting, { scheduler, api: backend, sign }, {
      answer: (answer) => void answers.push(answer),
      problem: (message) => void problems.push(message),
    });
    return { loop, answers, problems };
  };

  it("keeps trying a receipt the backend did not take, and says so meanwhile", async () => {
    const sim = new Sim();
    const backend = new Backend(sim);
    backend.failing = 3;
    const { problems } = start(sim, backend, job({ initial: backend.answer() }));

    await sim.run(MINUTE + 1_000);
    expect(backend.receipts).toEqual([]);
    expect(problems.at(-1)).toMatch(/minute 1 was not delivered.*502.*Trying again/);

    await sim.run(9_000);
    expect(backend.receipts.map((receipt) => receipt.minutes)).toEqual([1]);
    expect(backend.lateness()[0]).toBeLessThanOrEqual(10_000);
    expect(problems.at(-1)).toBeUndefined();
  });

  it("catches up with one receipt for all the minutes that passed", async () => {
    const sim = new Sim();
    const backend = new Backend(sim);
    backend.failing = 1_000;
    start(sim, backend, job({ initial: backend.answer() }));

    await sim.run(3 * MINUTE + 30_000);
    backend.failing = 0;
    await sim.run(5_000);

    expect(backend.receipts.map((receipt) => receipt.minutes)).toEqual([3]);
  });

  it("signs nothing without the session key, and still follows the session", async () => {
    const sim = new Sim();
    const backend = new Backend(sim);
    const { answers } = start(sim, backend, job({ secretKey: undefined, endSignature: undefined, initial: backend.answer() }));

    await sim.run(2 * MINUTE);

    expect(backend.receipts).toEqual([]);
    expect(backend.polls).toBeGreaterThanOrEqual(35);
    expect(answers.length).toBeGreaterThanOrEqual(35);
  });

  it("goes by the server's clock, not this machine's", async () => {
    const sim = new Sim();
    const backend = new Backend(sim);
    // This machine's clock is 40 s behind the server's.
    start(sim, backend, job({ initial: backend.answer() }), sim.scheduler(undefined, -40_000));

    await sim.run(MINUTE + 1_000);

    expect(backend.receipts.map((receipt) => receipt.minutes)).toEqual([1]);
    expect(backend.lateness()[0]).toBeLessThanOrEqual(1_000);
  });

  it("sends no receipt once the session has ended, and then only looks for the settlement", async () => {
    const sim = new Sim();
    const backend = new Backend(sim);
    start(sim, backend, job({ initial: backend.answer() }));

    await sim.run(MINUTE + 1_000);
    backend.session.status = "ended";
    const polls = backend.polls;
    await sim.run(3 * MINUTE);

    expect(backend.receipts.map((receipt) => receipt.minutes)).toEqual([1]);
    expect(backend.ends).toEqual([]);
    // Every five seconds now, not every three.
    expect(backend.polls - polls).toBeGreaterThanOrEqual(35);
    expect(backend.polls - polls).toBeLessThanOrEqual(37);
  });

  it("looks for the settlement of a session that still runs once its deadline has passed: it may be refunded", async () => {
    const sim = new Sim();
    const backend = new Backend(sim);
    start(sim, backend, job({ initial: backend.answer() }));
    await sim.run(MINUTE);
    expect(backend.settlementChecks).toBe(0);
    backend.session.deadline = sim.time;
    await sim.run(MINUTE);
    expect(backend.settlementChecks).toBeGreaterThanOrEqual(10);
  });

  it("rests once the session is settled", async () => {
    const sim = new Sim();
    const backend = new Backend(sim, { status: "settled" });
    start(sim, backend, job({ initial: backend.answer() }));

    await sim.run(5 * MINUTE);

    expect(backend.polls).toBe(0);
  });

  it("takes what the page learned, unless it is older than what it has", async () => {
    const sim = new Sim();
    const backend = new Backend(sim);
    const { loop } = start(sim, backend, job({ initial: backend.answer() }));
    await sim.run(MINUTE + 1_000);
    expect(backend.receipts).toHaveLength(1);

    // An answer from before the receipt arrives late: it must not make the
    // loop send minute 1 again or think the session younger than it is.
    const stale = { ...backend.answer(), now: START + 1_000 };
    stale.session.minutes = 0;
    expect(loop.take(stale)).toBe(false);

    // The page ended the session: nothing more is signed.
    backend.session.status = "ended";
    expect(loop.take(backend.answer())).toBe(true);
    await sim.run(2 * MINUTE);
    expect(backend.receipts).toHaveLength(1);
  });

  it("does nothing after it is stopped", async () => {
    const sim = new Sim();
    const backend = new Backend(sim);
    const { loop } = start(sim, backend, job({ initial: backend.answer() }));
    loop.stop();

    await sim.run(3 * MINUTE);

    expect(backend.receipts).toEqual([]);
    expect(backend.polls).toBe(0);
  });

  it("asks for the session first when it was given none", async () => {
    const sim = new Sim();
    const backend = new Backend(sim);
    const { answers } = start(sim, backend, job());

    await sim.run(MINUTE + 1_000);

    expect(answers[0]!.session.lockTxHash).toBe(LOCK);
    expect(backend.receipts.map((receipt) => receipt.minutes)).toEqual([1]);
  });
});
