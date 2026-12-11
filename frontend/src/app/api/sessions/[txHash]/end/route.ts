import { respond } from "@/server/errors";
import { endSession } from "@/server/sessions";
import { store } from "@/server/store";

export const dynamic = "force-dynamic";

/** POST /api/sessions/<lockTxHash>/end: stop taking receipts. */
export function POST(_: Request, { params }: { params: Promise<{ txHash: string }> }) {
  return respond(async () => {
    const { txHash } = await params;
    return { session: endSession(store().db, txHash, Date.now()), now: Date.now() };
  });
}
