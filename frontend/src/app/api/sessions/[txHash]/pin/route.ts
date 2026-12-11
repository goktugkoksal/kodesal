import { jsonBody, respond } from "@/server/errors";
import { sessionAnswer, submitPin } from "@/server/relay";
import { store } from "@/server/store";

export const dynamic = "force-dynamic";

/**
 * POST /api/sessions/<lockTxHash>/pin { pin, signature }
 *
 * The four digits Moonlight shows the buyer while pairing, signed with the
 * session key. Held for the seller's agent, which hands them to Sunshine.
 */
export function POST(request: Request, { params }: { params: Promise<{ txHash: string }> }) {
  return respond(async () => {
    const { txHash } = await params;
    const { pin, signature } = await jsonBody(request);
    const { db } = store();
    submitPin(db, txHash, { pin: pin as string, signature: signature as string }, Date.now());
    return sessionAnswer(db, txHash, Date.now());
  });
}
