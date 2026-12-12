import { jsonBody, respond } from "@/server/errors";
import { submitScreen } from "@/server/relay";
import { store } from "@/server/store";

export const dynamic = "force-dynamic";

/**
 * POST /api/sessions/<lockTxHash>/screen { width, height, hz, scale, signature }
 *
 * The size of the buyer's screen in CSS pixels, its refresh rate and its pixel ratio in percent,
 * signed with the session key. Held for the seller's agent, which puts the
 * machine's display in the nearest mode it has before it lets the buyer in.
 */
export function POST(request: Request, { params }: { params: Promise<{ txHash: string }> }) {
  return respond(async () => {
    const { txHash } = await params;
    submitScreen(store().db, txHash, (await jsonBody(request)) as never, Date.now());
    return { ok: true };
  });
}
