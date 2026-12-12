import type { SessionAnswer } from "../server/relay";

// The work a running session needs done on time: one signed receipt per
// billed minute, and a look at the session every few seconds. It is written
// against a scheduler so that it can run in a Web Worker, whose timers a
// browser does not hold back when the tab is in the background (a page's own
// timers may then fire only once a minute, which is later than a receipt may
// be). Nothing here touches the page.

export type Scheduler = {
  now(): number;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
};

export type ReceiptApi = {
  fetchSession(lockTxHash: string, checkSettlement?: boolean): Promise<SessionAnswer>;
  postReceipt(lockTxHash: string, minutes: number, signature: string): Promise<SessionAnswer>;
  endSession(lockTxHash: string, signature: string): Promise<SessionAnswer>;
};

export type SignReceipt = (
  secretKey: string,
  receipt: { escrowRef: { txHash: string; outputIndex: number }; minutes: number },
) => string;

export type ReceiptJob = {
  lockTxHash: string;
  /** How long a billed minute lasts. */
  minuteMs: number;
  /** The session key; without it the session is only followed. */
  secretKey?: string;
  /** The session key's signature over the end of the session, sent when the rented time is used up. */
  endSignature?: string;
  /** What the page already knows about the session. */
  initial?: SessionAnswer;
};

export type ReceiptEvents = {
  /** Newer news of the session. */
  answer(answer: SessionAnswer): void;
  /** A receipt that is not getting through, or undefined when that is over. */
  problem(message: string | undefined): void;
};

export type ReceiptDeps = { scheduler: Scheduler; api: ReceiptApi; sign: SignReceipt };

const TICK_MS = 250;
const POLL_MS = 3_000;
const SETTLEMENT_POLL_MS = 5_000;
const RETRY_MS = 2_000;

export type ReceiptLoop = {
  /** News of the session from elsewhere; false when the loop already knows newer. */
  take(answer: SessionAnswer): boolean;
  stop(): void;
};

export function runReceipts(job: ReceiptJob, deps: ReceiptDeps, events: ReceiptEvents): ReceiptLoop {
  const { scheduler, api, sign } = deps;
  let latest = job.initial;
  // The server's clock minus this one's: minutes are counted on the server's.
  let skew = latest === undefined ? 0 : latest.now - scheduler.now();
  let busy = false;
  let stopped = false;
  let retryAt = 0;
  let lastPoll = Number.NEGATIVE_INFINITY;
  let timer: unknown;

  const take = (answer: SessionAnswer): boolean => {
    if (latest !== undefined && answer.now < latest.now) return false;
    latest = answer;
    skew = answer.now - scheduler.now();
    return true;
  };

  const accept = (answer: SessionAnswer) => {
    if (!stopped && take(answer)) events.answer(answer);
  };

  const poll = (checkSettlement: boolean) => {
    lastPoll = scheduler.now();
    busy = true;
    api
      .fetchSession(job.lockTxHash, checkSettlement)
      .then(accept, () => undefined)
      .finally(() => {
        busy = false;
      });
  };

  const deliver = (minutes: number, outputIndex: number, secretKey: string) => {
    busy = true;
    Promise.resolve()
      .then(() => sign(secretKey, { escrowRef: { txHash: job.lockTxHash, outputIndex }, minutes }))
      .then((signature) => api.postReceipt(job.lockTxHash, minutes, signature))
      .then((answer) => {
        accept(answer);
        if (!stopped) events.problem(undefined);
      })
      .catch((cause: Error) => {
        retryAt = scheduler.now() + RETRY_MS;
        if (!stopped) {
          events.problem(`The receipt for minute ${minutes} was not delivered (${cause.message}). Trying again.`);
        }
      })
      .finally(() => {
        busy = false;
      });
  };

  const end = (signature: string) => {
    busy = true;
    api
      .endSession(job.lockTxHash, signature)
      .then(accept, () => {
        retryAt = scheduler.now() + RETRY_MS;
      })
      .finally(() => {
        busy = false;
      });
  };

  const work = () => {
    if (busy) return;
    const now = scheduler.now();
    const session = latest?.session;
    if (session === undefined) {
      if (now - lastPoll >= POLL_MS) poll(false);
      return;
    }
    if (session.status === "settled") return;
    // Past its deadline a session that still runs can be refunded: look for that too.
    if (session.status === "ended" || now + skew >= session.deadline) {
      if (now - lastPoll >= SETTLEMENT_POLL_MS) poll(true);
      return;
    }
    if (job.secretKey !== undefined && session.pairedAt !== null && now >= retryAt) {
      const elapsed = Math.floor((now + skew - session.pairedAt) / job.minuteMs);
      const due = Math.min(Math.max(0, elapsed), session.maxMinutes);
      if (due > session.minutes) return deliver(due, session.outputIndex, job.secretKey);
      if (job.endSignature !== undefined && session.minutes >= session.maxMinutes) return end(job.endSignature);
    }
    if (now - lastPoll >= POLL_MS) poll(false);
  };

  const tick = () => {
    if (stopped) return;
    work();
    timer = scheduler.setTimeout(tick, TICK_MS);
  };
  timer = scheduler.setTimeout(tick, 0);

  return {
    take,
    stop() {
      stopped = true;
      scheduler.clearTimeout(timer);
    },
  };
}

// --- The same loop behind a worker's message port ------------------------------

export type ToWorker =
  | { type: "start"; job: ReceiptJob }
  | { type: "answer"; answer: SessionAnswer }
  | { type: "stop" };

export type FromWorker = { type: "answer"; answer: SessionAnswer } | { type: "problem"; message: string | undefined };

export type WorkerScope = {
  onmessage: ((event: { data: ToWorker }) => void) | null;
  postMessage(message: FromWorker): void;
};

/** Run the loop for whoever is on the other side of `scope`. */
export function serveReceipts(scope: WorkerScope, deps: ReceiptDeps): void {
  let loop: ReceiptLoop | undefined;
  scope.onmessage = ({ data }) => {
    if (data.type === "start") {
      loop?.stop();
      loop = runReceipts(data.job, deps, {
        answer: (answer) => scope.postMessage({ type: "answer", answer }),
        problem: (message) => scope.postMessage({ type: "problem", message }),
      });
    } else if (data.type === "answer") {
      loop?.take(data.answer);
    } else {
      loop?.stop();
      loop = undefined;
    }
  };
}
