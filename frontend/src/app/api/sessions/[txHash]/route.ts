import { ApiError, respond } from "@/server/errors";
import { getSession, refreshSettlement } from "@/server/sessions";
import { store } from "@/server/store";

export const dynamic = "force-dynamic";

/**
 * GET /api/sessions/<lockTxHash>
 *
 * The session and the server's clock. With ?settlement=check the escrow is
 * looked up on-chain first, so a claim or refund shows as "settled".
 */
export function GET(request: Request, { params }: { params: Promise<{ txHash: string }> }) {
  return respond(async () => {
    const { txHash } = await params;
    const { db, chain } = store();
    const check = new URL(request.url).searchParams.get("settlement") === "check";
    const session =
      check && chain !== undefined
        ? await refreshSettlement(db, chain, txHash)
        : getSession(db, txHash);
    if (session === undefined) throw new ApiError(404, "No session is registered for this lock");
    return { session, now: Date.now() };
  });
}
