import { ApiError, respond } from "@/server/errors";
import { lookupAllowed } from "@/server/guard";
import { sessionAnswer } from "@/server/relay";
import { refreshSettlement } from "@/server/sessions";
import { store } from "@/server/store";

export const dynamic = "force-dynamic";

/**
 * GET /api/sessions/<lockTxHash>
 *
 * The session, what the seller's agent reported about it, and the server's
 * clock. With ?settlement=check the escrow is
 * looked up on-chain first, so a claim or refund shows as "settled".
 */
export function GET(request: Request, { params }: { params: Promise<{ txHash: string }> }) {
  return respond(async () => {
    const { txHash } = await params;
    const { db, chain } = store();
    const check = new URL(request.url).searchParams.get("settlement") === "check";
    // A caller that asks too often is answered from what is on record.
    if (check && chain !== undefined && lookupAllowed(request)) await refreshSettlement(db, chain, txHash);
    const answer = sessionAnswer(db, txHash, Date.now());
    if (answer === undefined) throw new ApiError(404, "No session is registered for this lock");
    return answer;
  });
}
