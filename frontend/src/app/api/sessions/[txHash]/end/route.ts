import { jsonBody, respond } from "@/server/errors";
import { sessionAnswer } from "@/server/relay";
import { endSession } from "@/server/sessions";
import { store } from "@/server/store";

export const dynamic = "force-dynamic";

/**
 * POST /api/sessions/<lockTxHash>/end { signature }
 *
 * The buyer ends the session: no more receipts are taken, and the seller's
 * agent closes the machine and claims. `signature` is the session key's over
 * the end of this session.
 */
export function POST(request: Request, { params }: { params: Promise<{ txHash: string }> }) {
  return respond(async () => {
    const { txHash } = await params;
    const { signature } = await jsonBody(request);
    const { db } = store();
    endSession(db, txHash, { signature: signature as string }, Date.now());
    return sessionAnswer(db, txHash, Date.now());
  });
}
