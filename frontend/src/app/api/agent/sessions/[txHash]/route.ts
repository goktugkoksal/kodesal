import { respond } from "@/server/errors";
import { agentView } from "@/server/relay";
import { store } from "@/server/store";

export const dynamic = "force-dynamic";

/**
 * GET /api/agent/sessions/<lockTxHash>
 *
 * What the seller's agent needs to serve and close a session: the latest
 * receipt, the buyer's signed PIN, screen size, picked game and end signal, its own earlier reports and
 * the server's clock. Everything from the buyer carries the session key's
 * signature, which the agent checks itself.
 */
export function GET(_: Request, { params }: { params: Promise<{ txHash: string }> }) {
  return respond(async () => {
    const { txHash } = await params;
    return agentView(store().db, txHash, Date.now());
  });
}
