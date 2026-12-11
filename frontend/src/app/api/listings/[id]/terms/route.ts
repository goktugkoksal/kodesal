import { jsonBody, respond } from "@/server/errors";
import { getListing } from "@/server/listings";
import { setTerms } from "@/server/sellers";
import { store } from "@/server/store";

export const dynamic = "force-dynamic";

/**
 * POST /api/listings/<id>/terms
 *   { payout, pricePerMinute, maxMinutes, openFrom, openTo, name?, at,
 *     signature: { key, signature }, token? }
 *
 * The seller sets price, hours and the machine's name, signed with the wallet of the payout
 * address. With the secret of the agent's onboarding link (token), the first
 * such request makes that wallet the listing's seller.
 */
export function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return respond(async () => {
    const { id } = await params;
    const { db } = store();
    await setTerms(db, id, (await jsonBody(request)) as never, Date.now());
    return getListing(db, id);
  });
}
