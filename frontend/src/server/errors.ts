import { NextResponse } from "next/server";

/** A request the backend refuses, with the HTTP status that says why. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** Sent as Retry-After, in seconds, when the refusal is for now only. */
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
}

/** The largest request body a route reads: an agent's description is the biggest, about 100 kB. */
export const MAX_BODY_BYTES = 256 * 1024;

/**
 * The bytes of a request body, read no further than `limit`: a body that is
 * longer, or says it is, is refused with 413 before it is held in memory.
 */
export async function bodyBytes(request: Request, limit = MAX_BODY_BYTES): Promise<Uint8Array<ArrayBuffer>> {
  const tooLarge = () => new ApiError(413, `The request body is larger than ${Math.floor(limit / 1024)} kB`);
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > limit) throw tooLarge();
  if (request.body === null) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/**
 * Run a route handler body and turn its result, or its refusal, into JSON.
 * Anything unexpected is logged here and answered without detail, so an
 * upstream error can never carry the provider key to a browser.
 */
export async function respond(run: () => unknown | Promise<unknown>, status = 200) {
  try {
    return NextResponse.json(await run(), { status });
  } catch (error) {
    if (error instanceof ApiError) {
      const headers: Record<string, string> =
        error.retryAfterSeconds === undefined ? {} : { "retry-after": String(error.retryAfterSeconds) };
      return NextResponse.json({ error: error.message }, { status: error.status, headers });
    }
    console.error(error instanceof Error ? error.message : "request failed");
    return NextResponse.json({ error: "The server could not handle this request" }, { status: 500 });
  }
}

/** The JSON object in a request body of at most MAX_BODY_BYTES; anything else is refused. */
export async function jsonBody(request: Request): Promise<Record<string, unknown>> {
  const bytes = await bodyBytes(request);
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    body = undefined;
  }
  if (body === undefined || body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new ApiError(400, "The request body must be a JSON object");
  }
  return body as Record<string, unknown>;
}
