import { NextResponse } from "next/server";

import { jsonBody, respond } from "@/server/errors";
import { readInvite } from "@/server/relay";
import { store } from "@/server/store";

export const dynamic = "force-dynamic";

/**
 * POST /api/sessions/<lockTxHash>/invite { at, signature }
 *
 * The link and PIN that let the buyer play in the browser, as the seller's
 * agent made them. They are a secret: answered only to a request signed with
 * the session key over its own time `at`, within a minute of the server's
 * clock, and never stored by a browser or a proxy on the way.
 */
export async function POST(request: Request, { params }: { params: Promise<{ txHash: string }> }) {
  const response = await respond(async () => {
    const { txHash } = await params;
    const { at, signature } = await jsonBody(request);
    return readInvite(store().db, txHash, { at: at as number, signature: signature as string }, Date.now());
  });
  response.headers.set("cache-control", "no-store");
  return response satisfies NextResponse;
}
