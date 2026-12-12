import {
  generateSessionKey,
  signEnd,
  signGame,
  signPin,
  signReceipt,
  signScreen,
  type AgentReport,
  type AgentSignature,
} from "kodesal-off-chain";
import { beforeEach, describe, expect, it } from "vitest";

import { MoonlightApp } from "./access.js";
import { FakeAccess } from "./access.fake.js";
import { Agent, type AgentDeps } from "./agent.js";
import type { AgentView, Backend, Registration } from "./backend.js";
import type { Escrow, ListingTerms } from "./checks.js";
import type { PairResult, Sunshine } from "./sunshine.js";

const START = 1_800_000_000_000;
const CLAIM_KEY = "ab".repeat(28);
const SELLER = "addr_test1seller";
const LOCK = "5b".repeat(32);
const LOCK_2 = "6c".repeat(32);
const key = generateSessionKey();

const listing: ListingTerms = {
  id: "t4",
  seller: SELLER,
  claimKey: CLAIM_KEY,
  pricePerMinute: 200_000,
  maxMinutes: 180,
};

const escrow = (lockTxHash = LOCK, over: Partial<Escrow> = {}, datum: Partial<Escrow["datum"]> = {}): Escrow => ({
  lockTxHash,
  outputIndex: 0,
  lovelace: 2_000_000n,
  onlyAda: true,
  datum: {
    buyer: "addr_test1buyer",
    seller: SELLER,
    sessionVk: key.publicKey,
    claimKey: CLAIM_KEY,
    pricePerMinute: 200_000n,
    maxMinutes: 10,
    deadline: START + 40 * 60_000,
    listingId: "t4",
    ...datum,
  },
  ...over,
});

/** The world around the agent: a chain, a backend, a Sunshine and a clock. */
class World {
  now = START;
  escrows: Escrow[] = [];
  claims: { lockTxHash: string; minutes: number; signature: string }[] = [];
  claimFails = false;
  /** Sessions the backend holds; undefined until registered. */
  views = new Map<string, Omit<AgentView, "now">>();
  registration: Registration = "registered";
  backendDown = new Set<string>();
  reports: AgentReport[] = [];
  /** What happened at Sunshine, in order. */
  sunshineLog: string[] = [];
  pairResult: PairResult = { ok: true };
  /** How long Sunshine takes to answer a pairing. */
  pairTakesMs = 0;
  sunshineDown = false;
  /** Set to have buyers play in the browser instead of pairing Moonlight. */
  browser: FakeAccess | undefined;
  log: string[] = [];
  /** The listing's terms as the marketplace gives them right now. */
  terms: ListingTerms = listing;

  /** The buyer's browser registered the session. */
  open(lockTxHash = LOCK) {
    this.views.set(lockTxHash, {
      session: { startedAt: this.now },
      receipt: null,
      pin: null,
      endSignal: null,
      events: [],
    });
  }

  receipt(minutes: number, lockTxHash = LOCK, secretKey = key.secretKey) {
    this.views.get(lockTxHash)!.receipt = {
      minutes,
      signature: signReceipt(secretKey, { escrowRef: { txHash: lockTxHash, outputIndex: 0 }, minutes }),
    };
  }

  pin(digits: string, secretKey = key.secretKey) {
    this.views.get(LOCK)!.pin = {
      pin: digits,
      signature: signPin(secretKey, LOCK, digits),
      submittedAt: this.now,
    };
  }

  kinds(lockTxHash = LOCK) {
    return this.reports.filter((report) => report.lockTxHash === lockTxHash).map((report) => report.kind);
  }

  deps(): AgentDeps {
    const backend: Backend = {
      listing: async (id) => (id === this.terms.id ? this.terms : undefined),
      register: async (lockTxHash) => {
        if (this.registration === "registered") this.open(lockTxHash);
        return this.registration;
      },
      view: async (lockTxHash) => {
        if (this.backendDown.has(lockTxHash)) throw new Error("The backend cannot be reached");
        const view = this.views.get(lockTxHash);
        return view && structuredClone({ ...view, now: this.now });
      },
      report: async ({ signature, ...report }) => {
        expect(signature).toEqual({ key: "agent", signature: JSON.stringify(report) });
        this.reports.push(report);
        // As the backend does, the invitation itself is kept out of the events.
        const detail = report.kind === "invite" ? "" : report.detail;
        this.views.get(report.lockTxHash)!.events.push({ kind: report.kind, detail, at: report.at });
      },
    };
    const sunshine: Sunshine = {
      version: async () => "test",
      pair: async (pin, name) => {
        this.sunshineLog.push(`pair ${pin} ${name}`);
        this.now += this.pairTakesMs;
        return this.pairResult;
      },
      closeSession: async () => {
        if (this.sunshineDown) throw new Error("Sunshine: no connection");
        this.sunshineLog.push("close");
      },
    };
    return {
      chain: {
        escrows: async () => this.escrows,
        claim: async (subject, receipt) => {
          if (this.claimFails) throw new Error("the transaction was rejected");
          this.sunshineLog.push("claim");
          this.browser?.asked.push("claim");
          this.claims.push({ lockTxHash: subject.lockTxHash, ...receipt });
          return "c1".repeat(32);
        },
      },
      backend,
      access: this.browser ?? new MoonlightApp(sunshine),
      sign: async (report): Promise<AgentSignature> => ({ key: "agent", signature: JSON.stringify(report) }),
      own: { claimKey: CLAIM_KEY, seller: SELLER, streamHost: "cafe-t4.example" },
      timing: { intervalMs: 60_000, toleranceMs: 30_000, pairingMs: 300_000 },
      now: () => this.now,
      log: (line) => this.log.push(line),
    };
  }
}

let world: World;
let agent: Agent;
beforeEach(() => {
  world = new World();
  agent = new Agent(world.deps());
  world.escrows = [escrow()];
});

/**
 * A session the agent has accepted and paired at START, `minutes` into it
 * with receipts up to date. What Sunshine was asked so far is forgotten.
 */
async function running(minutes = 0) {
  await agent.tick();
  world.pin("4821");
  await agent.tick();
  world.sunshineLog = [];
  if (minutes > 0) {
    world.now = START + minutes * 60_000;
    world.receipt(minutes);
    await agent.tick();
  }
}

describe("a new escrow", () => {
  it("is registered with the backend and accepted, naming the host to connect to", async () => {
    await agent.tick();
    expect(world.views.has(LOCK)).toBe(true);
    expect(world.reports).toEqual([{ lockTxHash: LOCK, kind: "accepted", detail: "cafe-t4.example", at: START }]);
  });

  it("is accepted once, however often the agent looks", async () => {
    await agent.tick();
    await agent.tick();
    expect(world.kinds()).toEqual(["accepted"]);
  });

  it("is accepted when the buyer's browser registered it first", async () => {
    world.open();
    await agent.tick();
    expect(world.kinds()).toEqual(["accepted"]);
  });

  it("is left alone when it names another agent's claim key", async () => {
    world.escrows = [escrow(LOCK, {}, { claimKey: "ef".repeat(28) })];
    await agent.tick();
    expect(world.views.size).toBe(0);
    expect(world.reports).toEqual([]);
    expect(world.log).toEqual([]);
  });

  it("is not registered when it fails a check", async () => {
    world.escrows = [escrow(LOCK, { onlyAda: false })];
    await agent.tick();
    expect(world.views.size).toBe(0);
    expect(world.log.join("\n")).toMatch(/only ADA/);
  });

  it("is refused, with the reason, when it fails a check and the buyer's browser registered it", async () => {
    world.open();
    world.escrows = [escrow(LOCK, { lovelace: 1_999_999n })];
    await agent.tick();
    await agent.tick();
    expect(world.reports).toEqual([
      { lockTxHash: LOCK, kind: "refused", detail: "it locks less than its full duration costs", at: START },
    ]);
    expect(world.sunshineLog).toEqual([]);
  });

  it("waits while the backend cannot see the lock yet", async () => {
    world.registration = "not-yet";
    await agent.tick();
    expect(world.reports).toEqual([]);
    world.registration = "registered";
    await agent.tick();
    expect(world.kinds()).toEqual(["accepted"]);
  });

  it("is dropped when the backend refuses to register it", async () => {
    world.registration = { refused: "This escrow was locked for another listing" };
    await agent.tick();
    expect(world.reports).toEqual([]);
    expect(world.log.join("\n")).toMatch(/another listing/);
  });

  it("is refused when its buyer is the agent's own seller: one line in the log, nobody let in, nothing claimed", async () => {
    world.open();
    world.escrows = [escrow(LOCK, {}, { buyer: SELLER })];
    await agent.tick();
    world.receipt(3);
    await agent.tick();
    await agent.tick();
    expect(world.kinds()).toEqual(["refused"]);
    expect(world.reports[0]!.detail).toMatch(/self-rental/);
    expect(world.log.filter((line) => /self-rental/.test(line))).toHaveLength(1);
    expect(world.log.join("\n")).toMatch(/refunded after its deadline/);
    expect(world.sunshineLog).toEqual([]);
    expect(world.claims).toEqual([]);
  });

  it("is refused while the seller has paused the machine, from the next look on and without a restart", async () => {
    world.terms = { ...listing, paused: true };
    world.open();
    await agent.tick();
    expect(world.kinds()).toEqual(["refused"]);
    expect(world.reports[0]!.detail).toMatch(/paused/);
    // Made available again: the next lock is taken on the same running agent.
    world.terms = { ...listing, paused: false };
    world.escrows = [escrow(LOCK), escrow(LOCK_2)];
    world.open(LOCK_2);
    await agent.tick();
    expect(world.kinds(LOCK_2)).toEqual(["accepted"]);
  });

  it("takes a new price from its next look at the marketplace, and keeps serving a session it accepted at the old one", async () => {
    await agent.tick();
    expect(world.kinds()).toEqual(["accepted"]);
    world.terms = { ...listing, pricePerMinute: 900_000, paused: true };
    world.receipt(1);
    await agent.tick();
    expect(world.kinds()).toEqual(["accepted"]);
    // A lock still made at the old price is no longer taken.
    world.escrows = [escrow(LOCK), escrow(LOCK_2)];
    world.open(LOCK_2);
    world.terms = { ...listing, pricePerMinute: 900_000 };
    await agent.tick();
    expect(world.reports.at(-1)).toMatchObject({ lockTxHash: LOCK_2, kind: "refused" });
    expect(world.kinds()).not.toContain("ended");
  });
});

describe("pairing", () => {
  beforeEach(() => agent.tick());

  it("hands the buyer's PIN to Sunshine and reports the pairing", async () => {
    world.now += 20_000;
    world.pin("4821");
    await agent.tick();
    expect(world.sunshineLog).toEqual([`pair 4821 cafe-${LOCK.slice(0, 8)}`]);
    expect(world.reports.at(-1)).toEqual({ lockTxHash: LOCK, kind: "paired", detail: "", at: world.now });
  });

  it("times the pairing from when Sunshine confirmed it", async () => {
    world.pairTakesMs = 7_000;
    world.pin("4821");
    await agent.tick();
    expect(world.reports.at(-1)).toEqual({ lockTxHash: LOCK, kind: "paired", detail: "", at: START + 7_000 });
  });

  it("hands a PIN over only once", async () => {
    world.pin("4821");
    await agent.tick();
    await agent.tick();
    expect(world.sunshineLog).toHaveLength(1);
  });

  it("reports why pairing failed, and tries the next PIN the buyer sends", async () => {
    world.pairResult = { ok: false, why: "Sunshine did not accept the PIN" };
    world.pin("0000");
    await agent.tick();
    expect(world.reports.at(-1)).toMatchObject({ kind: "pairing-failed", detail: "Sunshine did not accept the PIN" });
    world.pairResult = { ok: true };
    world.now += 10_000;
    world.pin("4821");
    await agent.tick();
    expect(world.reports.at(-1)).toMatchObject({ kind: "paired" });
    expect(world.sunshineLog).toHaveLength(2);
  });

  it("ignores a PIN the session key did not sign", async () => {
    world.pin("4821", generateSessionKey().secretKey);
    await agent.tick();
    expect(world.sunshineLog).toEqual([]);
    expect(world.kinds()).toEqual(["accepted"]);
  });

  it("ignores a PIN that has been lying around for more than four minutes", async () => {
    world.pin("4821");
    world.receipt(4);
    world.now += 4 * 60_000 + 1;
    await agent.tick();
    expect(world.sunshineLog).toEqual([]);
  });

  it("does not pair for an escrow it refused", async () => {
    world.escrows = [escrow(), escrow(LOCK_2)];
    world.open(LOCK_2);
    await agent.tick();
    expect(world.kinds(LOCK_2)).toEqual(["refused"]);
    world.views.get(LOCK_2)!.pin = { pin: "4821", signature: signPin(key.secretKey, LOCK_2, "4821"), submittedAt: world.now };
    await agent.tick();
    expect(world.sunshineLog).toEqual([]);
  });
});

describe("the end of a session", () => {
  it("on the buyer's signal: unpairs, then claims with the latest receipt", async () => {
    await running(3);
    world.now += 20_000;
    world.views.get(LOCK)!.endSignal = signEnd(key.secretKey, LOCK);
    await agent.tick();
    expect(world.sunshineLog).toEqual(["close", "claim"]);
    expect(world.claims).toEqual([{ lockTxHash: LOCK, ...world.views.get(LOCK)!.receipt! }]);
    expect(world.reports.slice(2)).toEqual([
      { lockTxHash: LOCK, kind: "ended", detail: "the buyer ended it", at: world.now },
      { lockTxHash: LOCK, kind: "claimed", detail: "c1".repeat(32), at: world.now },
    ]);
  });

  it("does not come from an end signal somebody else signed", async () => {
    await running(3);
    world.views.get(LOCK)!.endSignal = signEnd(generateSessionKey().secretKey, LOCK);
    await agent.tick();
    expect(world.sunshineLog).toEqual([]);
  });

  it("when receipts stop: unpairs and claims what was signed", async () => {
    await running(3);
    world.now = START + 4 * 60_000 + 30_000;
    await agent.tick();
    expect(world.claims).toEqual([]);
    world.now += 1;
    await agent.tick();
    expect(world.sunshineLog).toEqual(["close", "claim"]);
    expect(world.claims[0].minutes).toBe(3);
    expect(world.reports[2]).toMatchObject({ kind: "ended", detail: "no receipt arrived for minute 4 within 30 seconds of when it was due" });
  });

  it("when the rented time is used up: unpairs and claims all of it", async () => {
    await running(10);
    expect(world.sunshineLog).toEqual(["close", "claim"]);
    expect(world.claims[0].minutes).toBe(10);
  });

  it("without any receipt: unpairs and claims nothing", async () => {
    await running();
    world.now = START + 90_001;
    await agent.tick();
    await agent.tick();
    expect(world.sunshineLog).toEqual(["close"]);
    expect(world.claims).toEqual([]);
    expect(world.kinds()).toEqual(["accepted", "paired", "ended"]);
  });

  it("does not claim with a receipt the session key did not sign", async () => {
    await running();
    world.now = START + 60_000;
    world.receipt(1, LOCK, generateSessionKey().secretKey);
    world.now = START + 90_001;
    await agent.tick();
    expect(world.claims).toEqual([]);
    expect(world.reports.at(-1)).toMatchObject({ kind: "ended", detail: "no receipt arrived for the first minute within 30 seconds of when it was due" });
  });

  it("claims once while the claim is on its way to a block", async () => {
    await running(10);
    world.now += 30_000;
    await agent.tick();
    expect(world.claims).toHaveLength(1);
  });

  it("claims again when the escrow is still there four minutes later", async () => {
    await running(10);
    world.now += 4 * 60_000 + 1;
    await agent.tick();
    expect(world.claims).toHaveLength(2);
    expect(world.sunshineLog).toEqual(["close", "claim", "claim"]);
  });

  it("tries the claim again after a failure", async () => {
    world.claimFails = true;
    await running(10);
    expect(world.kinds()).toEqual(["accepted", "paired", "ended"]);
    world.claimFails = false;
    await agent.tick();
    expect(world.claims).toHaveLength(1);
    expect(world.sunshineLog).toEqual(["close", "claim"]);
  });

  it("does not claim once the deadline is too close", async () => {
    world.escrows = [escrow(LOCK, {}, { deadline: START + 20 * 60_000 })];
    await running(3);
    world.now = START + 20 * 60_000 - 60_000;
    await agent.tick();
    expect(world.claims).toEqual([]);
    expect(world.log.join("\n")).toMatch(/deadline/);
  });

  it("claims even when Sunshine cannot be reached, and unpairs as soon as it can", async () => {
    world.sunshineDown = true;
    await running(10);
    expect(world.claims).toHaveLength(1);
    expect(world.sunshineLog).toEqual(["claim"]);
    world.escrows = [];
    world.sunshineDown = false;
    await agent.tick();
    expect(world.sunshineLog).toEqual(["claim", "close"]);
    await agent.tick();
    expect(world.sunshineLog).toEqual(["claim", "close"]);
  });
});

describe("the clock", () => {
  it("does not run before a device is paired", async () => {
    await agent.tick();
    world.now = START + 4 * 60_000;
    await agent.tick();
    expect(world.kinds()).toEqual(["accepted"]);
    expect(world.sunshineLog).toEqual([]);
  });

  it("starts at the pairing: the first receipt is due a minute after it", async () => {
    await agent.tick();
    world.now = START + 2 * 60_000;
    world.pin("4821");
    await agent.tick();
    world.now = START + 2 * 60_000 + 90_000;
    await agent.tick();
    expect(world.kinds()).toEqual(["accepted", "paired"]);
    world.now += 1;
    await agent.tick();
    expect(world.reports.at(-1)).toMatchObject({ kind: "ended", detail: "no receipt arrived for the first minute within 30 seconds of when it was due" });
  });

  it("frees the machine when nobody pairs a device in five minutes", async () => {
    await agent.tick();
    world.now = START + 5 * 60_000 + 1;
    await agent.tick();
    expect(world.reports.at(-1)).toMatchObject({ kind: "ended", detail: "no device was paired within 5 minutes" });
    expect(world.sunshineLog).toEqual(["close"]);
    expect(world.claims).toEqual([]);
    world.escrows = [escrow(), escrow(LOCK_2, {}, { deadline: world.now + 40 * 60_000 })];
    await agent.tick();
    expect(world.kinds(LOCK_2)).toEqual(["accepted"]);
  });

  it("keeps the machine for a running session the backend cannot show just now", async () => {
    await running(1);
    world.backendDown.add(LOCK);
    world.escrows = [escrow(LOCK_2), escrow()];
    await agent.tick();
    expect(world.kinds(LOCK_2)).toEqual(["refused"]);
    expect(world.sunshineLog).toEqual([]);
  });

  it("unpairs the last buyer before it pairs the next, when that was still owed", async () => {
    world.sunshineDown = true;
    await running(10);
    world.escrows = [escrow(LOCK_2, {}, { deadline: world.now + 40 * 60_000 })];
    await agent.tick();
    world.views.get(LOCK_2)!.pin = { pin: "7733", signature: signPin(key.secretKey, LOCK_2, "7733"), submittedAt: world.now };
    await agent.tick();
    expect(world.sunshineLog).toEqual(["claim"]);

    world.sunshineDown = false;
    await agent.tick();
    expect(world.sunshineLog).toEqual(["claim", "close", "pair 7733 cafe-6c6c6c6c"]);
  });
});

describe("one machine, one session", () => {
  it("refuses a second escrow while a session runs", async () => {
    await running(1);
    world.escrows = [escrow(LOCK_2), escrow()];
    await agent.tick();
    expect(world.reports.at(-1)).toMatchObject({ lockTxHash: LOCK_2, kind: "refused", detail: expect.stringMatching(/in use/) });
    expect(world.sunshineLog).toEqual([]);
  });

  it("accepts the next escrow once the session is over", async () => {
    await running(10);
    world.escrows = [escrow(LOCK_2, {}, { deadline: world.now + 40 * 60_000 })];
    await agent.tick();
    expect(world.kinds(LOCK_2)).toEqual(["accepted"]);
  });
});

describe("a restarted agent", () => {
  const restart = () => (agent = new Agent(world.deps()));

  it("carries on with the session it had accepted", async () => {
    await running(2);
    restart();
    world.escrows = [escrow(LOCK_2), escrow()];
    await agent.tick();
    expect(world.kinds()).toEqual(["accepted", "paired"]);
    expect(world.kinds(LOCK_2)).toEqual(["refused"]);
    expect(world.sunshineLog).toEqual([]);
  });

  it("does not take up an escrow it had refused, even with the machine free", async () => {
    await running(1);
    world.escrows = [escrow(), escrow(LOCK_2)];
    await agent.tick();
    expect(world.kinds(LOCK_2)).toEqual(["refused"]);
    restart();
    world.escrows = [escrow(LOCK_2)];
    await agent.tick();
    expect(world.kinds(LOCK_2)).toEqual(["refused"]);
  });

  it("claims a session it had closed, without touching Sunshine again", async () => {
    world.claimFails = true;
    await running(10);
    world.claimFails = false;
    restart();
    await agent.tick();
    expect(world.sunshineLog).toEqual(["close", "claim"]);
    expect(world.kinds()).toEqual(["accepted", "paired", "ended", "claimed"]);
  });

  it("leaves a closed session without a receipt alone", async () => {
    await running();
    world.now = START + 90_001;
    await agent.tick();
    restart();
    await agent.tick();
    expect(world.sunshineLog).toEqual(["close"]);
    expect(world.kinds()).toEqual(["accepted", "paired", "ended"]);
  });
});

describe("trouble with one escrow", () => {
  it("does not keep the agent from the others", async () => {
    world.escrows = [escrow(LOCK_2), escrow()];
    world.backendDown.add(LOCK_2);
    await agent.tick();
    expect(world.kinds()).toEqual(["accepted"]);
    expect(world.log.join("\n")).toMatch(/cannot be reached/);
  });
});

describe("playing in the browser", () => {
  let access: FakeAccess;
  beforeEach(() => {
    access = new FakeAccess();
    world.browser = access;
    agent = new Agent(world.deps());
  });
  const invites = () => world.reports.filter((report) => report.kind === "invite");

  /** The buyer opened the link and their stream runs; `minutes` later, receipts are up to date. */
  async function playing(minutes = 0) {
    await agent.tick();
    access.buyerJoined = true;
    await agent.tick();
    access.asked = [];
    if (minutes > 0) {
      world.now = START + minutes * 60_000;
      world.receipt(minutes);
      await agent.tick();
    }
  }

  it("accepts an escrow without naming a Moonlight host", async () => {
    await agent.tick();
    expect(world.reports[0]).toMatchObject({ kind: "accepted", detail: "" });
  });

  it("makes an invitation for the session's rented time and reports it to the buyer", async () => {
    await agent.tick();
    expect(access.asked).toEqual(["invite 5b5b5b5b 10"]);
    expect(invites()).toEqual([
      { lockTxHash: LOCK, kind: "invite", detail: JSON.stringify(access.next), at: START },
    ]);
  });

  it("makes one invitation, however often the agent looks", async () => {
    await agent.tick();
    await agent.tick();
    await agent.tick();
    expect(access.asked).toEqual(["invite 5b5b5b5b 10"]);
    expect(invites()).toHaveLength(1);
  });

  it("tries again when the invitation could not be made, keeping the machine for the session", async () => {
    access.inviteFails = true;
    world.escrows.push(escrow(LOCK_2));
    await agent.tick();
    expect(invites()).toHaveLength(0);
    expect(world.kinds(LOCK_2)).toEqual(["refused"]);

    access.inviteFails = false;
    await agent.tick();
    expect(invites()).toHaveLength(1);
  });

  it("gives the session up when the invitation still cannot be made after ninety seconds", async () => {
    access.inviteFails = true;
    await agent.tick();
    world.now += 60_000;
    await agent.tick();
    expect(world.kinds()).toEqual(["accepted"]);

    world.now += 31_000;
    await agent.tick();
    expect(world.kinds()).toEqual(["accepted", "machine-problem"]);
    expect(world.reports.at(-1)!.detail).toBe("the machine could not get ready for the stream");
    expect(access.asked.at(-1)).toBe("close 5b5b5b5b");
    expect(world.log.at(-1)).toMatch(/^5b5b5b5b: gave the session up after 91 s/);

    // Given up for good, even when the machine works again; the buyer ends it.
    access.inviteFails = false;
    access.asked = [];
    world.now += 10_000;
    await agent.tick();
    expect(access.asked).toEqual([]);
    expect(world.kinds()).toEqual(["accepted", "machine-problem"]);
  });

  it("closes a session it gave up when the buyer ends it, and claims nothing", async () => {
    access.inviteFails = true;
    await agent.tick();
    world.now += 91_000;
    await agent.tick();
    world.views.get(LOCK)!.endSignal = signEnd(key.secretKey, LOCK);
    await agent.tick();
    expect(world.kinds()).toEqual(["accepted", "machine-problem", "ended"]);
    expect(access.asked).not.toContain("claim");
  });

  it("gives the session up when the last buyer still cannot be shut out after ninety seconds", async () => {
    agent = new Agent({ ...world.deps(), cleanStart: true });
    access.closeFails = true;
    await agent.tick();
    world.now += 91_000;
    await agent.tick();
    expect(world.kinds()).toEqual(["accepted", "machine-problem"]);
    expect(invites()).toHaveLength(0);
  });

  it("accepts a lock while Steam is not ready, and lets the buyer in once it is", async () => {
    let why: string | undefined = "Steam is updating";
    agent = new Agent({ ...world.deps(), ready: async () => why });
    await agent.tick();
    world.now += 30_000;
    await agent.tick();
    expect(world.kinds()).toEqual(["accepted"]);
    expect(invites()).toHaveLength(0);

    why = undefined;
    world.now += 10_000;
    await agent.tick();
    expect(invites()).toHaveLength(1);
    expect(world.kinds()).not.toContain("machine-problem");
  });

  it("gives the session up when Steam is still not ready after ninety seconds", async () => {
    agent = new Agent({ ...world.deps(), ready: async () => "Steam is updating" });
    await agent.tick();
    world.now += 91_000;
    await agent.tick();
    expect(world.kinds()).toEqual(["accepted", "machine-problem"]);
    expect(invites()).toHaveLength(0);
  });

  it("does not ask whether Steam is ready once the buyer has their invitation", async () => {
    let asked = 0;
    let why: string | undefined;
    agent = new Agent({ ...world.deps(), ready: async () => (asked++, why) });
    await agent.tick();
    expect(invites()).toHaveLength(1);
    const before = asked;
    why = "Steam is updating";
    world.now += 91_000;
    await agent.tick();
    expect(asked).toBe(before);
    expect(world.kinds()).not.toContain("machine-problem");
  });

  it("writes one line for each try that fails", async () => {
    access.inviteFails = true;
    await agent.tick();
    const before = world.log.length;
    world.now += 17_000;
    await agent.tick();
    expect(world.log.length - before).toBe(1);
    expect(world.log.at(-1)).not.toMatch(/\n/);
  });

  it("does not give up a session whose invitation was made, however long the buyer takes", async () => {
    await agent.tick();
    world.now += 200_000;
    await agent.tick();
    expect(world.kinds()).toEqual(["accepted", "invite"]);
  });

  it("makes none for an escrow it refused", async () => {
    world.escrows = [escrow(LOCK, { lovelace: 1n })];
    world.open();
    await agent.tick();
    expect(world.kinds()).toEqual(["refused"]);
    expect(access.asked).toEqual([]);
  });

  it("starts the clock when the buyer's stream runs, not when the invitation is made", async () => {
    await agent.tick();
    world.now += 90_000;
    await agent.tick();
    expect(world.kinds()).toEqual(["accepted", "invite"]);

    access.buyerJoined = true;
    await agent.tick();
    expect(world.reports.at(-1)).toEqual({ lockTxHash: LOCK, kind: "paired", detail: "", at: START + 90_000 });
  });

  it("reports the buyer's arrival once", async () => {
    await playing();
    await agent.tick();
    expect(world.kinds().filter((kind) => kind === "paired")).toHaveLength(1);
  });

  it("frees the machine, unbilled, when nobody joins in five minutes", async () => {
    await agent.tick();
    world.now += 300_001;
    await agent.tick();
    expect(world.kinds()).toEqual(["accepted", "invite", "ended"]);
    expect(access.asked).toEqual(["invite 5b5b5b5b 10", "close 5b5b5b5b"]);
    expect(world.claims).toEqual([]);
  });

  it("does not hand a PIN the buyer sends to anything", async () => {
    await agent.tick();
    world.pin("4821");
    await agent.tick();
    expect(access.asked).toEqual(["invite 5b5b5b5b 10"]);
    expect(world.kinds()).toEqual(["accepted", "invite"]);
  });

  it("at the end: revokes the invitation and stops the stream, then claims", async () => {
    await playing(3);
    world.views.get(LOCK)!.endSignal = signEnd(key.secretKey, LOCK);
    await agent.tick();
    expect(access.asked).toEqual(["close 5b5b5b5b", "claim"]);
    expect(access.live).toBeUndefined();
    expect(world.claims).toMatchObject([{ lockTxHash: LOCK, minutes: 3 }]);
  });

  it("claims even when the invitation cannot be revoked, and revokes as soon as it can", async () => {
    await playing(3);
    access.closeFails = true;
    world.views.get(LOCK)!.endSignal = signEnd(key.secretKey, LOCK);
    await agent.tick();
    expect(world.claims).toMatchObject([{ lockTxHash: LOCK, minutes: 3 }]);
    expect(access.live).toBeDefined();

    access.closeFails = false;
    world.escrows = [];
    await agent.tick();
    expect(access.live).toBeUndefined();
  });

  it("finishes shutting the last buyer out before it invites the next", async () => {
    await playing(3);
    access.closeFails = true;
    world.views.get(LOCK)!.endSignal = signEnd(key.secretKey, LOCK);
    await agent.tick();
    access.asked = [];

    world.escrows = [escrow(LOCK_2, {}, { deadline: world.now + 40 * 60_000 })];
    await agent.tick();
    await agent.tick();
    expect(world.kinds(LOCK_2)).toEqual(["accepted"]);
    expect(access.asked).toEqual([]);

    access.closeFails = false;
    await agent.tick();
    expect(access.asked).toEqual(["close 5b5b5b5b", "invite 6c6c6c6c 10"]);
    expect(access.live).toBeDefined();
    await agent.tick();
    expect(access.asked).toEqual(["close 5b5b5b5b", "invite 6c6c6c6c 10"]);
  });

  it("names the session in the log when its stream is closed, also on a later try", async () => {
    await playing(3);
    access.closeFails = true;
    world.views.get(LOCK)!.endSignal = signEnd(key.secretKey, LOCK);
    await agent.tick();
    expect(world.log.join("\n")).toMatch(/^5b5b5b5b: could not revoke/m);
    access.closeFails = false;
    world.escrows = [];
    await agent.tick();
    expect(world.log.at(-1)).toMatch(/^5b5b5b5b: stream closed/);
  });

  it("carries on after a restart without a second invitation", async () => {
    await agent.tick();
    agent = new Agent(world.deps());
    await agent.tick();
    access.buyerJoined = true;
    await agent.tick();
    expect(invites()).toHaveLength(1);
    expect(world.kinds()).toEqual(["accepted", "invite", "paired"]);
  });

  it("never writes the link or the PIN to its log", async () => {
    await playing(2);
    world.views.get(LOCK)!.endSignal = signEnd(key.secretKey, LOCK);
    await agent.tick();
    const lines = world.log.join("\n");
    expect(world.log.length).toBeGreaterThan(2);
    expect(lines).not.toContain(access.next.pin);
    expect(lines).not.toContain("s3cr3t");
    expect(lines).not.toContain("play.example");
  });
  describe("when the display follows the buyer's screen", () => {
    const size = { width: 1470, height: 956, hz: 120, scale: 200 };
    const tell = (of = size, secretKey = key.secretKey) => {
      world.views.get(LOCK)!.screen = { ...of, signature: signScreen(secretKey, LOCK, of) };
    };
    beforeEach(() => {
      access.wantsScreen = true;
    });

    it("makes the invitation for the screen the buyer's page told before the escrow was accepted", async () => {
      world.open();
      tell();
      await agent.tick();
      expect(access.screens).toEqual([size]);
      expect(invites()).toHaveLength(1);
    });

    it("waits for the screen, and invites as soon as it is told", async () => {
      await agent.tick();
      expect(world.kinds()).toEqual(["accepted"]);
      world.now += 5_000;
      await agent.tick();
      expect(invites()).toHaveLength(0);
      tell();
      world.now += 5_000;
      await agent.tick();
      expect(access.screens).toEqual([size]);
    });

    it("stops waiting after twenty seconds and invites without one", async () => {
      await agent.tick();
      world.now += 15_000;
      await agent.tick();
      expect(invites()).toHaveLength(0);
      world.now += 5_000;
      await agent.tick();
      expect(access.screens).toEqual([undefined]);
      expect(invites()).toHaveLength(1);
    });

    it("takes no screen the session key did not sign", async () => {
      world.open();
      tell(size, generateSessionKey().secretKey);
      await agent.tick();
      world.now += 20_000;
      await agent.tick();
      expect(access.screens).toEqual([undefined]);

      world.views.get(LOCK)!.screen = { ...size, width: 3840, signature: signScreen(key.secretKey, LOCK, size) };
      expect(access.screens).toEqual([undefined]);
    });

    it("takes no screen whose size was changed after it was signed", async () => {
      world.open();
      world.views.get(LOCK)!.screen = { ...size, width: 3840, signature: signScreen(key.secretKey, LOCK, size) };
      await agent.tick();
      world.now += 20_000;
      await agent.tick();
      expect(access.screens).toEqual([undefined]);
    });
  });

  it("does not wait for a screen when nothing on the machine follows it", async () => {
    await agent.tick();
    expect(access.screens).toEqual([undefined]);
  });

  describe("on a Steam-only machine, with a game the buyer picked", () => {
    /** What the game launcher was told, in order. */
    let steps: string[];
    const pick = (appId: number, secretKey = key.secretKey, signedFor = appId) => {
      world.views.get(LOCK)!.game = { appId, signature: signGame(secretKey, LOCK, signedFor) };
    };
    beforeEach(() => {
      steps = [];
      agent = new Agent({
        ...world.deps(),
        games: { step: async (session, appId) => void steps.push(`${session.slice(0, 8)} ${appId}`) },
      });
    });

    it("tells the launcher on every look once the buyer's stream runs, not before", async () => {
      world.open();
      pick(730);
      await agent.tick();
      await agent.tick();
      expect(world.kinds()).toEqual(["accepted", "invite"]);
      expect(steps).toEqual([]);
      access.buyerJoined = true;
      await agent.tick();
      expect(world.kinds()).toEqual(["accepted", "invite", "paired"]);
      await agent.tick();
      await agent.tick();
      expect(steps).toEqual(["5b5b5b5b 730", "5b5b5b5b 730"]);
    });

    it("takes a game that is picked after the buyer is in", async () => {
      await playing(1);
      expect(steps).toEqual([]);
      pick(1245620);
      await agent.tick();
      expect(steps).toEqual(["5b5b5b5b 1245620"]);
    });

    it("takes no game the session key did not sign, nor one changed after it was signed", async () => {
      await playing(1);
      pick(730, generateSessionKey().secretKey);
      await agent.tick();
      pick(570, key.secretKey, 730);
      await agent.tick();
      world.views.get(LOCK)!.game = { appId: 730, signature: "" };
      await agent.tick();
      expect(steps).toEqual([]);
    });

    it("gives up without a word when the session ends", async () => {
      await playing(2);
      pick(730);
      await agent.tick();
      expect(steps).toHaveLength(1);
      world.views.get(LOCK)!.endSignal = signEnd(key.secretKey, LOCK);
      await agent.tick();
      await agent.tick();
      expect(steps).toHaveLength(1);
      expect(world.kinds()).toContain("ended");
    });

    it("starts nothing where no launcher is set up", async () => {
      agent = new Agent(world.deps());
      await playing(1);
      pick(730);
      await agent.tick();
      expect(steps).toEqual([]);
      expect(world.kinds()).toEqual(["accepted", "invite", "paired"]);
    });
  });

  describe("on a machine that cannot take a buyer", () => {
    it("refuses a lock: nobody is let in", async () => {
      agent = new Agent({ ...world.deps(), unfit: () => "no list of the seller's Steam games is recorded on this machine" });
      await agent.tick();
      await agent.tick();
      expect(world.kinds()).not.toContain("accepted");
      expect(access.asked).toEqual([]);
      expect(world.log.filter((line) => /refused, no list of the seller's Steam games/.test(line))).toHaveLength(1);
    });
  });

  describe("with nobody on the machine", () => {
    let idle: number;
    beforeEach(() => {
      idle = 0;
      agent = new Agent({ ...world.deps(), idle: async () => void idle++ });
    });

    it("says so at the end of every look", async () => {
      world.escrows = [];
      await agent.tick();
      await agent.tick();
      expect(idle).toBe(2);
    });

    it("does not say so while a session holds the machine, and does again once it is closed", async () => {
      await playing(2);
      expect(idle).toBe(0);
      world.views.get(LOCK)!.endSignal = signEnd(key.secretKey, LOCK);
      await agent.tick();
      world.escrows = [];
      await agent.tick();
      expect(idle).toBeGreaterThan(0);
    });

    it("does not say so while the last buyer is not shut out", async () => {
      await playing(2);
      access.closeFails = true;
      world.views.get(LOCK)!.endSignal = signEnd(key.secretKey, LOCK);
      await agent.tick();
      world.escrows = [];
      await agent.tick();
      expect(idle).toBe(0);
      access.closeFails = false;
      await agent.tick();
      expect(idle).toBe(1);
    });

    it("does not say so before the closing at the agent's start is done", async () => {
      agent = new Agent({ ...world.deps(), idle: async () => void idle++, cleanStart: true });
      world.escrows = [];
      access.closeFails = true;
      await agent.tick();
      expect(idle).toBe(0);
      access.closeFails = false;
      await agent.tick();
      expect(idle).toBe(1);
    });
  });

  describe("at the agent's start", () => {
    beforeEach(() => {
      agent = new Agent({ ...world.deps(), cleanStart: true });
    });

    it("closes whatever an earlier run left open, once, when no session is running", async () => {
      world.escrows = [];
      await agent.tick();
      await agent.tick();
      expect(access.asked).toEqual(["close at-start"]);
      expect(world.log.join("\n")).toMatch(/^Start: nobody is on the machine/m);
    });

    it("closes before the first buyer is let in", async () => {
      await agent.tick();
      expect(access.asked).toEqual(["close at-start", "invite 5b5b5b5b 10"]);
    });

    it("closes for a session that ended while the agent was down, which is then only claimed", async () => {
      await playing(2);
      world.views.get(LOCK)!.events.push({ kind: "ended", detail: "the buyer ended it", at: world.now });
      agent = new Agent({ ...world.deps(), cleanStart: true });
      await agent.tick();
      expect(access.asked).toEqual(["close at-start", "claim"]);
    });

    it("leaves a session that is running alone", async () => {
      agent = new Agent(world.deps());
      await playing(2);
      agent = new Agent({ ...world.deps(), cleanStart: true });
      await agent.tick();
      await agent.tick();
      expect(access.asked).toEqual([]);
      expect(access.live).toBeDefined();
    });

    it("lets nobody in while that closing fails, and tries it again", async () => {
      access.closeFails = true;
      await agent.tick();
      expect(invites()).toHaveLength(0);
      expect(world.log.join("\n")).toMatch(/^Start: the machine could not be closed/m);
      access.closeFails = false;
      await agent.tick();
      expect(access.asked).toEqual(["close at-start", "invite 5b5b5b5b 10"]);
    });

    it("waits with it until the backend can be asked about every escrow", async () => {
      world.open();
      world.backendDown.add(LOCK);
      await agent.tick();
      expect(access.asked).toEqual([]);
      world.backendDown.delete(LOCK);
      await agent.tick();
      expect(access.asked[0]).toBe("close at-start");
    });
  });
});
