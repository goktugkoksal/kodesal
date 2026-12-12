import { jsonBody, respond } from "@/server/errors";
import { submitGame } from "@/server/relay";
import { store } from "@/server/store";

export const dynamic = "force-dynamic";

/**
 * POST /api/sessions/<lockTxHash>/game { appId, signature }
 *
 * The Steam game the buyer picked before renting, signed with the session
 * key. Held for the seller's agent, which starts it once the buyer has signed
 * in to Steam, if it is one of the machine's installed games.
 */
export function POST(request: Request, { params }: { params: Promise<{ txHash: string }> }) {
  return respond(async () => {
    const { txHash } = await params;
    submitGame(store().db, txHash, (await jsonBody(request)) as never, Date.now());
    return { ok: true };
  });
}
