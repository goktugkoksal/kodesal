import { jsonBody, respond } from "@/server/errors";
import { addRating } from "@/server/reputation";
import { store } from "@/server/store";

export const dynamic = "force-dynamic";

/**
 * POST /api/sessions/<lockTxHash>/rating { stars, tags, signature }
 *
 * The buyer rates a session that has settled with the seller paid: one to
 * five stars and tags, signed with the session key or the buyer's wallet.
 * Once per session; never from the machine's own seller.
 */
export function POST(request: Request, { params }: { params: Promise<{ txHash: string }> }) {
  return respond(async () => {
    const { txHash } = await params;
    return addRating(store().db, txHash, (await jsonBody(request)) as never, Date.now());
  });
}
