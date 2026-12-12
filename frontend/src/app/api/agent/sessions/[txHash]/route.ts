import { respond } from "@/server/errors";
import { agentViewFor } from "@/server/relay";
import { store } from "@/server/store";

export const dynamic = "force-dynamic";

/**
 * GET /api/agent/sessions/<lockTxHash>
 *   x-agent-at: <POSIX ms>, x-agent-key, x-agent-signature
 *
 * What the seller's agent needs to serve and close a session: the latest
 * receipt, the buyer's signed PIN, screen size, picked game and end signal, its own earlier reports and
 * the server's clock. Answered only to the agent of the session's listing:
 * the headers carry its CIP-8 signature, made with the claim key, over a
 * "view" note of this lock transaction at the time x-agent-at. Everything
 * from the buyer carries the session key's signature, which the agent checks
 * itself.
 */
export async function GET(request: Request, { params }: { params: Promise<{ txHash: string }> }) {
  const response = await respond(async () => {
    const { txHash } = await params;
    const at = request.headers.get("x-agent-at") ?? "";
    const proof = {
      at: /^[0-9]{1,16}$/.test(at) ? Number(at) : Number.NaN,
      signature: {
        key: request.headers.get("x-agent-key") as string,
        signature: request.headers.get("x-agent-signature") as string,
      },
    };
    return agentViewFor(store().db, txHash, proof, Date.now());
  });
  response.headers.set("cache-control", "no-store");
  return response;
}
