import { jsonBody, respond } from "@/server/errors";
import { sessionAnswer } from "@/server/relay";
import { addReceipt } from "@/server/sessions";
import { store } from "@/server/store";

export const dynamic = "force-dynamic";

/**
 * POST /api/sessions/<lockTxHash>/receipts { minutes, signature }
 *
 * A usage receipt from the buyer's browser. Kept only if the escrow's session
 * key signed it.
 */
export function POST(request: Request, { params }: { params: Promise<{ txHash: string }> }) {
  return respond(async () => {
    const { txHash } = await params;
    const { minutes, signature } = await jsonBody(request);
    const { db } = store();
    addReceipt(db, txHash, { minutes: minutes as number, signature: signature as string }, Date.now());
    return sessionAnswer(db, txHash, Date.now());
  });
}
