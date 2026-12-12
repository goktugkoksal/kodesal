import { ApiError, respond } from "@/server/errors";
import { walletId } from "@/server/keys";
import { machinesOf, sellerSummaries } from "@/server/reputation";
import { store } from "@/server/store";

export const dynamic = "force-dynamic";

/**
 * GET /api/machines?seller=<address>
 *
 * The machines the wallet of that address is the seller of, each with the
 * sessions it was paid for. All of it is public: the listings are, and the
 * claims are on-chain. `seller` is the seller in one line, as
 * the machines' cards show them; null for a wallet with no machine.
 */
export function GET(request: Request) {
  return respond(() => {
    const seller = new URL(request.url).searchParams.get("seller");
    if (seller === null || seller.length < 8 || seller.length > 200) {
      throw new ApiError(400, "seller must be a wallet address");
    }
    const { db, config } = store();
    const now = Date.now();
    const machines = machinesOf(db, seller, config.deployment?.feeBps ?? 0, now);
    const listings = machines.map((machine) => machine.listing);
    // The seller's own line, as their machines' cards carry it.
    return { machines, seller: sellerSummaries(db, listings).get(walletId(seller)) ?? null, now };
  });
}
