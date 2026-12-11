import { jsonBody, respond } from "@/server/errors";
import { addAgentReport } from "@/server/relay";
import { store } from "@/server/store";

export const dynamic = "force-dynamic";

/**
 * POST /api/agent/sessions/<lockTxHash>/reports
 *   { lockTxHash, kind, detail, at, signature: { key, signature } }
 *
 * A report from the seller's agent: accepted, refused, invite, paired,
 * pairing-failed, machine-problem, ended or claimed. Taken only when signed (CIP-8) with the
 * claim key of the session's listing.
 */
export function POST(request: Request, { params }: { params: Promise<{ txHash: string }> }) {
  return respond(async () => {
    const { txHash } = await params;
    const body = await jsonBody(request);
    await addAgentReport(store().db, txHash, body as never, Date.now());
    return { ok: true };
  });
}
