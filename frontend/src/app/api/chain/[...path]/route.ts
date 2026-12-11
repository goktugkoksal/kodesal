import { NextResponse } from "next/server";

import { callerOf, RateLimiter } from "@/server/ratelimit";
import { store } from "@/server/store";

export const dynamic = "force-dynamic";

// The browser's chain provider. Pages point a Blockfrost client at /api/chain
// and this forwards to the configured Blockfrost-compatible API, adding the
// key on the way, so the key never reaches a browser. Reads pass through;
// the only writes are the ones a wallet transaction needs. Sellers' agents
// reach the chain the same way, so that a seller needs no provider key. Each
// caller may ask only so often (server/ratelimit.ts): it is one key for all.

const SEGMENT = /^[A-Za-z0-9_.-]+$/;
const WRITABLE = new Set(["tx/submit", "utils/txs/evaluate", "utils/txs/evaluate/utxos"]);

const refuse = (status: number, error: string) => NextResponse.json({ error }, { status });

// One for the process; on globalThis so that a reload in development keeps counting.
const limiter = ((globalThis as { __cafeChainLimiter?: RateLimiter }).__cafeChainLimiter ??= new RateLimiter());

async function forward(request: Request, segments: string[]) {
  const verdict = limiter.take(callerOf(request), Date.now());
  if (!verdict.ok) {
    return NextResponse.json(
      { error: "Too many requests to the chain from this address; slow down" },
      { status: 429, headers: { "retry-after": String(verdict.retryAfterSeconds) } },
    );
  }
  const { upstream } = store().config;
  if (upstream === undefined) {
    return refuse(
      503,
      "No chain provider key is configured: set BLOCKFROST_PROJECT_ID or DEMETER_API_KEY in frontend/.env.local",
    );
  }
  if (segments.some((segment) => !SEGMENT.test(segment) || segment.startsWith("."))) {
    return refuse(400, "Not a provider path");
  }
  const path = segments.join("/");
  if (request.method === "POST" && !WRITABLE.has(path)) {
    return refuse(403, "This path is read-only here");
  }

  const headers: Record<string, string> = { ...upstream.headers };
  const contentType = request.headers.get("content-type");
  if (contentType !== null) headers["content-type"] = contentType;
  try {
    const answer = await fetch(`${upstream.url}/${path}${new URL(request.url).search}`, {
      method: request.method,
      headers,
      body: request.method === "POST" ? await request.arrayBuffer() : undefined,
      cache: "no-store",
    });
    return new NextResponse(await answer.arrayBuffer(), {
      status: answer.status,
      headers: { "content-type": answer.headers.get("content-type") ?? "application/json" },
    });
  } catch {
    // Not the cause: it can name the upstream URL, and Demeter's holds the key.
    return refuse(502, "The chain provider is not reachable");
  }
}

type Context = { params: Promise<{ path: string[] }> };

export async function GET(request: Request, { params }: Context) {
  return forward(request, (await params).path);
}

export async function POST(request: Request, { params }: Context) {
  return forward(request, (await params).path);
}
