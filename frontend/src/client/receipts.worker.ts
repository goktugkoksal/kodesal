// The receipt loop of a session, in a Web Worker: a browser holds back the
// timers of a page in a background tab, but not a worker's, and the buyer is
// in another tab (the stream) for the whole session. Only the receipt code of
// the off-chain library is loaded here, not the Mesh SDK.
import { signReceipt } from "kodesal-off-chain/receipt";

import * as api from "./api";
import { serveReceipts, type WorkerScope } from "./receipts";

serveReceipts(self as unknown as WorkerScope, {
  scheduler: {
    now: () => Date.now(),
    setTimeout: (run, ms) => setTimeout(run, ms),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  },
  api,
  sign: signReceipt,
});
