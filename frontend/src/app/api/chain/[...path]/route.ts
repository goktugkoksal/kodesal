import { NextResponse } from "next/server";

import {
  cappedBody,
  CHAIN_TIMEOUT_MS,
  forwardable,
  MAX_CHAIN_REQUEST_BYTES,
} from "@/server/chainproxy";
import { ApiError, bodyBytes } from "@/server/errors";
import { callerOf, RateLimiter } from "@/server/ratelimit";
import { NO_PROVIDER, store } from "@/server/store";

export const dynamic = "force-dynamic";

// The browser's chain provider. Pages point a Blockfrost client at /api/chain
// and this forwards to the configured Blockfrost-compatible API, adding the
// key on the way, so the key never reaches a browser. Only the reads the
// pages and the agents make pass through, and the writes a wallet transaction
// needs (server/chainproxy.ts). Sellers' agents reach the chain the same way,
// so that a seller needs no provider key. Each caller may ask only so often
// (server/ratelimit.ts): it is one key for all.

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
  if (upstream === undefined) return refuse(503, NO_PROVIDER);

  const target = forwardable(request.method, segments, new URL(request.url).searchParams);
  if (!target.ok) {
    // So that a path the pages turn out to need shows up in the server's log.
    if (target.status === 403) console.warn(`chain proxy: refused ${request.method} ${segments.join("/").slice(0, 200)}`);
    return refuse(target.status, target.error);
  }

  let body: Uint8Array<ArrayBuffer> | undefined;
  if (request.method === "POST") {
    try {
      body = await bodyBytes(request, MAX_CHAIN_REQUEST_BYTES);
    } catch (error) {
      return refuse(error instanceof ApiError ? error.status : 400, "The request body is too large for the chain");
    }
  }
  const headers: Record<string, string> = { ...upstream.headers };
  const contentType = request.headers.get("content-type");
  if (contentType !== null) headers["content-type"] = contentType.slice(0, 100);
  try {
    const answer = await fetch(`${upstream.url}/${target.path}${target.search}`, {
      method: request.method,
      headers,
      body,
      cache: "no-store",
      // A redirect could name the provider's address, and Demeter's holds the key.
      redirect: "manual",
      signal: AbortSignal.timeout(CHAIN_TIMEOUT_MS),
    });
    if (answer.status >= 300 && answer.status < 400) return refuse(502, "The chain provider did not answer the request");
    const bytes = await cappedBody(answer);
    if (bytes === undefined) return refuse(502, "The chain provider's answer is too large to pass on");
    return new NextResponse(bytes, {
      status: answer.status,
      headers: {
        "content-type": answer.headers.get("content-type") ?? "application/json",
        "cache-control": "no-store",
      },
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
