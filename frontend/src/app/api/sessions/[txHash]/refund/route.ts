import { jsonBody, respond } from "@/server/errors";
import { sessionAnswer } from "@/server/relay";
import { noteRefund } from "@/server/sessions";
import { store } from "@/server/store";

export const dynamic = "force-dynamic";

/**
 * POST /api/sessions/<lockTxHash>/refund { txHash }
 *
 * The buyer's page submitted a refund of the escrow. The hash is only a
 * transaction to check: the session settles once the chain shows it in a
 * block spending the escrow (see refreshSettlement).
 */
export function POST(request: Request, { params }: { params: Promise<{ txHash: string }> }) {
  return respond(async () => {
    const { txHash } = await params;
    const body = await jsonBody(request);
    const { db } = store();
    noteRefund(db, txHash, body.txHash, Date.now());
    return sessionAnswer(db, txHash, Date.now());
  });
}
