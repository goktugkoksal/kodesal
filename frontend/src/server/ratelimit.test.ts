import { describe, expect, it } from "vitest";

import { callerOf, RateLimiter } from "./ratelimit";

const limits = { caller: { burst: 5, perSecond: 1 }, everyone: { burst: 12, perSecond: 2 } };

describe("the chain proxy's rate limit", () => {
  it("lets a caller's burst through, then refuses with the time to wait", () => {
    const limiter = new RateLimiter(limits);
    for (let i = 0; i < 5; i++) expect(limiter.take("a", 1_000)).toEqual({ ok: true });
    expect(limiter.take("a", 1_000)).toEqual({ ok: false, retryAfterSeconds: 1 });
  });

  it("gives a caller back one request per second, up to the burst", () => {
    const limiter = new RateLimiter(limits);
    for (let i = 0; i < 5; i++) limiter.take("a", 0);
    expect(limiter.take("a", 999).ok).toBe(false);
    expect(limiter.take("a", 1_000).ok).toBe(true);
    expect(limiter.take("a", 1_000).ok).toBe(false);
    // A long pause does not add up to more than the burst.
    for (let i = 0; i < 5; i++) expect(limiter.take("a", 3_600_000).ok).toBe(true);
    expect(limiter.take("a", 3_600_000).ok).toBe(false);
  });

  it("counts every caller on its own", () => {
    const limiter = new RateLimiter(limits);
    for (let i = 0; i < 5; i++) limiter.take("a", 0);
    expect(limiter.take("a", 0).ok).toBe(false);
    expect(limiter.take("b", 0).ok).toBe(true);
  });

  it("caps all callers together, however many names they come under", () => {
    const limiter = new RateLimiter(limits);
    const answers = Array.from({ length: 20 }, (_, i) => limiter.take(`caller-${i}`, 0).ok);
    expect(answers.filter(Boolean)).toHaveLength(12);
    expect(limiter.take("someone-new", 0)).toEqual({ ok: false, retryAfterSeconds: 1 });
  });

  it("does not charge a caller for a request the shared cap refused", () => {
    const limiter = new RateLimiter(limits);
    for (let i = 0; i < 12; i++) limiter.take(`caller-${i}`, 0);
    expect(limiter.take("a", 0).ok).toBe(false);
    // Half a second later one request fits again, and "a" still has its whole burst.
    expect(limiter.take("a", 500).ok).toBe(true);
    expect(limiter.take("a", 3_600_000).ok).toBe(true);
  });

  it("forgets callers that have been away, so the list cannot grow without end", () => {
    const limiter = new RateLimiter(limits);
    for (let i = 0; i < 1_000; i++) limiter.take(`caller-${i}`, i * 1_000);
    expect(limiter.size).toBeLessThan(20);
  });
});

describe("who a request is from", () => {
  const request = (headers: Record<string, string>) => new Request("http://cafe.example/api/chain/blocks/latest", { headers });

  it("is the address the server saw it come from", () => {
    expect(callerOf(request({ "x-forwarded-for": "100.64.0.9" }))).toBe("100.64.0.9");
  });

  it("is the last hop when a proxy chain is given, the one nearest this server", () => {
    expect(callerOf(request({ "x-forwarded-for": "203.0.113.7, 100.64.0.9" }))).toBe("100.64.0.9");
  });

  it("is one shared name when the server saw no address", () => {
    expect(callerOf(request({}))).toBe("unknown");
  });
});
