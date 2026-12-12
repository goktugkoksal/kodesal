import { jsonBody, respond } from "@/server/errors";
import { describeListing } from "@/server/sellers";
import { store } from "@/server/store";

export const dynamic = "force-dynamic";

/**
 * POST /api/agent/listing
 *   { at, detail, signature: { key, signature } }
 *
 * An agent describes its machine; detail is JSON { agentAddress, gpu, vramGb,
 * cpu, ramGb, os, city, country, games: [{ appId, name }], steamOnly?, onboardHash? }.
 * Signed (CIP-8) with the agent's claim key, which is what names the listing.
 * Answers { id, seller, token }.
 */
export function POST(request: Request) {
  return respond(async () => describeListing(store().db, (await jsonBody(request)) as never, Date.now()));
}
