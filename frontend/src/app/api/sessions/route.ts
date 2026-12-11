import { ApiError, jsonBody, respond } from "@/server/errors";
import { registerSession } from "@/server/sessions";
import { requireChain, store } from "@/server/store";

export const dynamic = "force-dynamic";

/**
 * POST /api/sessions { lockTxHash, listingId }
 *
 * Register the session of a lock transaction. Answers 404 until the lock is
 * in a block; the page retries.
 */
export function POST(request: Request) {
  return respond(async () => {
    const { lockTxHash, listingId } = await jsonBody(request);
    if (typeof lockTxHash !== "string" || typeof listingId !== "string") {
      throw new ApiError(400, "lockTxHash and listingId are required");
    }
    return registerSession(store().db, requireChain(), { lockTxHash, listingId }, Date.now());
  });
}
