import { jsonBody, respond } from "@/server/errors";
import { heartbeat } from "@/server/sellers";
import { store } from "@/server/store";

export const dynamic = "force-dynamic";

/**
 * POST /api/agent/heartbeat
 *   { at, detail, signature: { key, signature } }
 *
 * An agent says it is running; detail is JSON { lovelace }, its balance.
 * Signed like a description. The listing counts as online for 90 seconds
 * after each. Answers { id, seller, token }.
 */
export function POST(request: Request) {
  return respond(async () => heartbeat(store().db, (await jsonBody(request)) as never, Date.now()));
}
