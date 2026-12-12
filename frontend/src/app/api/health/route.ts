import { NextResponse } from "next/server";

import { store } from "@/server/store";

export const dynamic = "force-dynamic";

/**
 * GET /api/health
 *
 * Whether this server can do its work: 200 when the database answers, 503
 * when it does not. Says which network it is on and whether a chain provider
 * key and the deployment are configured, never the key itself. What a
 * container's health check and an uptime monitor ask.
 */
export function GET() {
  const headers = { "cache-control": "no-store" };
  try {
    const { db, config } = store();
    db.prepare("SELECT 1").get();
    return NextResponse.json(
      {
        ok: true,
        network: config.network,
        provider: config.upstream !== undefined,
        deployment: config.deployment !== undefined,
      },
      { headers },
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : "health check failed");
    return NextResponse.json({ ok: false }, { status: 503, headers });
  }
}
