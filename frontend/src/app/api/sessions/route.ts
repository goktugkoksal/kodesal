import { ApiError, jsonBody, respond } from "@/server/errors";
import { lookupAllowed, requireLookup } from "@/server/guard";
import { sessionsOfWallet } from "@/server/reputation";
import { getSession, registerSession } from "@/server/sessions";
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
    // A session already on record is answered from the database; only a new
    // one is looked up on-chain, and those lookups are counted per caller.
    const { db } = store();
    if (getSession(db, lockTxHash) === undefined) requireLookup(request);
    return registerSession(db, requireChain(), { lockTxHash, listingId }, Date.now());
  });
}

/**
 * GET /api/sessions?buyer=<address>
 *
 * Everything the wallet of that address rented: the sessions on record whose
 * escrow names it as buyer, and its escrows the contract still holds, also
 * ones locked from another browser. `chainSeen` is false when the chain could
 * not be asked (or this caller asks too often), and then only the sessions on record are answered. All of it
 * is public: an escrow's datum names its buyer on-chain.
 */
export function GET(request: Request) {
  return respond(async () => {
    const buyer = new URL(request.url).searchParams.get("buyer");
    if (buyer === null || buyer.length < 8 || buyer.length > 200) {
      throw new ApiError(400, "buyer must be a wallet address");
    }
    const { db, chain } = store();
    const escrows = lookupAllowed(request) ? await chain?.escrows().catch(() => undefined) : undefined;
    return { sessions: sessionsOfWallet(db, buyer, escrows), chainSeen: escrows !== undefined, now: Date.now() };
  });
}
