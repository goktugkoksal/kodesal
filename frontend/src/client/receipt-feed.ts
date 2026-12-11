import * as api from "./api";
import {
  runReceipts,
  type FromWorker,
  type ReceiptEvents,
  type ReceiptJob,
  type ReceiptLoop,
  type ToWorker,
} from "./receipts";
import type { SessionAnswer } from "./api";

// Starts the receipt loop of a session for a page. In a Web Worker when the
// browser has them; on the page itself when the worker cannot be started,
// which works as long as the tab stays in front.

export type ReceiptFeed = {
  /** News of the session the page got itself (it ended the session, sent a PIN). */
  take(answer: SessionAnswer): void;
  stop(): void;
};

/** Ask the browser not to freeze this tab while a session runs. */
function holdAwake(name: string): () => void {
  let release = () => undefined as void;
  try {
    void navigator.locks
      ?.request(name, { mode: "shared" }, () => new Promise<void>((resolve) => (release = resolve)))
      .catch(() => undefined);
  } catch {
    // Not every browser has Web Locks; the worker runs without one.
  }
  return () => release();
}

export function startReceipts(job: ReceiptJob, events: ReceiptEvents): ReceiptFeed {
  const letGo = holdAwake(`cafe.session.${job.lockTxHash}`);
  let latest = job.initial;
  let worker: Worker | undefined;
  let onPage: ReceiptLoop | undefined;
  let stopped = false;

  const fallBack = () => {
    worker?.terminate();
    worker = undefined;
    if (stopped || onPage !== undefined) return;
    void import("kodesal-off-chain/receipt").then(({ signReceipt }) => {
      if (stopped) return;
      onPage = runReceipts(
        { ...job, initial: latest },
        {
          scheduler: {
            now: () => Date.now(),
            setTimeout: (run, ms) => setTimeout(run, ms),
            clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
          },
          api,
          sign: signReceipt,
        },
        events,
      );
    });
  };

  try {
    worker = new Worker(new URL("./receipts.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      if (stopped) return;
      if (data.type === "answer") {
        latest = data.answer;
        events.answer(data.answer);
      } else {
        events.problem(data.message);
      }
    };
    worker.onerror = fallBack;
    worker.postMessage({ type: "start", job } satisfies ToWorker);
  } catch {
    fallBack();
  }

  return {
    take(answer) {
      latest = answer;
      worker?.postMessage({ type: "answer", answer } satisfies ToWorker);
      onPage?.take(answer);
    },
    stop() {
      stopped = true;
      worker?.postMessage({ type: "stop" } satisfies ToWorker);
      worker?.terminate();
      onPage?.stop();
      letGo();
    },
  };
}
