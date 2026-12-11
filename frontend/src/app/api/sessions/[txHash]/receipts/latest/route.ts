import { ApiError, respond } from "@/server/errors";
import { latestReceipt } from "@/server/sessions";
import { store } from "@/server/store";

export const dynamic = "force-dynamic";

/**
 * GET /api/sessions/<lockTxHash>/receipts/latest
 *
 * What a claim needs: the receipt for the most minutes, { minutes, signature }.
 */
export function GET(_: Request, { params }: { params: Promise<{ txHash: string }> }) {
  return respond(async () => {
    const { txHash } = await params;
    const receipt = latestReceipt(store().db, txHash);
    if (receipt === undefined) throw new ApiError(404, "No receipt is held for this lock");
    return receipt;
  });
}
