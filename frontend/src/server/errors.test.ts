import { describe, expect, it } from "vitest";

import { ApiError, bodyBytes, jsonBody, MAX_BODY_BYTES, respond } from "./errors";

const post = (body: BodyInit, headers: Record<string, string> = {}) =>
  new Request("http://localhost/api/x", { method: "POST", body, headers });

async function status(run: () => Promise<unknown>): Promise<number> {
  try {
    await run();
  } catch (error) {
    if (error instanceof ApiError) return error.status;
    throw error;
  }
  throw new Error("expected a refusal, but the call went through");
}

describe("a request body", () => {
  it("is read as a JSON object", async () => {
    expect(await jsonBody(post('{"minutes":2}'))).toEqual({ minutes: 2 });
  });

  it("is refused when it is no JSON object", async () => {
    for (const body of ["", "nonsense", "[1]", "null", '"text"', "7"]) expect(await status(() => jsonBody(post(body)))).toBe(400);
    expect(await status(() => jsonBody(post(new Uint8Array([0xff, 0xfe, 0x7b, 0x7d]))))).toBe(400);
  });

  it("is refused with 413 when it is longer than the limit, whether or not it says so", async () => {
    const large = JSON.stringify({ detail: "x".repeat(MAX_BODY_BYTES) });
    expect(await status(() => jsonBody(post(large)))).toBe(413);
    expect(await status(() => jsonBody(post("{}", { "content-length": String(MAX_BODY_BYTES + 1) })))).toBe(413);
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        controller.enqueue(new Uint8Array(64 * 1024));
      },
    });
    const request = new Request("http://localhost/api/x", { method: "POST", body: endless, duplex: "half" } as RequestInit);
    expect(await status(() => bodyBytes(request))).toBe(413);
    // It stopped reading soon after the limit instead of taking it all in.
    expect(sent).toBeLessThan(12);
  });

  it("is taken up to the limit", async () => {
    expect((await bodyBytes(post("x".repeat(100)), 100)).byteLength).toBe(100);
    expect(await status(() => bodyBytes(post("x".repeat(101)), 100))).toBe(413);
  });
});

describe("a refusal", () => {
  it("says how long to wait when it is for now only", async () => {
    const response = await respond(() => {
      throw new ApiError(429, "slow down", 7);
    });
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("7");
  });
});
