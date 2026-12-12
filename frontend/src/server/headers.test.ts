import { describe, expect, it } from "vitest";

import { contentSecurityPolicy, fromOwnPages, securityHeaders } from "./headers";

describe("the API's origin check", () => {
  it("serves a program that names no origin, such as a seller's agent", () => {
    expect(fromOwnPages(null, "playmeter.io")).toBe(true);
  });

  it("serves the site's own pages, whatever the scheme and the case", () => {
    expect(fromOwnPages("https://playmeter.io", "playmeter.io")).toBe(true);
    expect(fromOwnPages("http://localhost:3000", "localhost:3000")).toBe(true);
    expect(fromOwnPages("https://PlayMeter.io", "playmeter.io")).toBe(true);
  });

  it("refuses a page of any other origin", () => {
    expect(fromOwnPages("https://evil.example", "playmeter.io")).toBe(false);
    expect(fromOwnPages("https://playmeter.io.evil.example", "playmeter.io")).toBe(false);
    expect(fromOwnPages("https://www.playmeter.io", "playmeter.io")).toBe(false);
    expect(fromOwnPages("http://localhost:3001", "localhost:3000")).toBe(false);
    expect(fromOwnPages("null", "playmeter.io")).toBe(false);
    expect(fromOwnPages("https://playmeter.io", null)).toBe(false);
  });
});

describe("the security headers", () => {
  const policy = (development: boolean) =>
    Object.fromEntries(
      contentSecurityPolicy(development)
        .split("; ")
        .map((directive) => [directive.split(" ")[0], directive.split(" ").slice(1)]),
    );

  it("load scripts and data from the site alone, with WebAssembly and no eval in production", () => {
    const { "script-src": scripts, "connect-src": connect, "default-src": fallback } = policy(false);
    expect(fallback).toEqual(["'self'"]);
    expect(scripts).toContain("'wasm-unsafe-eval'");
    expect(scripts).not.toContain("'unsafe-eval'");
    expect(scripts.filter((source) => source.startsWith("http"))).toEqual([]);
    expect(connect.filter((source) => source.includes(":") && !["data:", "blob:"].includes(source))).toEqual([]);
  });

  it("let development reload and evaluate", () => {
    expect(policy(true)["script-src"]).toContain("'unsafe-eval'");
    expect(policy(true)["connect-src"]).toContain("ws:");
    expect(policy(true)).not.toHaveProperty("upgrade-insecure-requests");
  });

  it("keep the site out of frames and name the stream's origin and the wallet extensions", () => {
    expect(policy(false)["frame-ancestors"]).toEqual(["'none'"]);
    expect(policy(false)["frame-src"]).toEqual(
      expect.arrayContaining(["https://stream.moonlightweb.top", "chrome-extension:", "moz-extension:"]),
    );
    expect(policy(false)["object-src"]).toEqual(["'none'"]);
    expect(securityHeaders(false)).toMatchObject({ "x-frame-options": "DENY", "x-content-type-options": "nosniff" });
  });
});
