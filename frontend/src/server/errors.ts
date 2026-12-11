import { NextResponse } from "next/server";

/** A request the backend refuses, with the HTTP status that says why. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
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
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error(error instanceof Error ? error.message : "request failed");
    return NextResponse.json({ error: "The server could not handle this request" }, { status: 500 });
  }
}

/** The JSON object in a request body; anything else is refused. */
export async function jsonBody(request: Request): Promise<Record<string, unknown>> {
  const body = await request.json().catch(() => undefined);
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new ApiError(400, "The request body must be a JSON object");
  }
  return body as Record<string, unknown>;
}
