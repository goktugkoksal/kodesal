import { describe, expect, it } from "vitest";

import { agentSettings } from "./config.js";

const complete = {
  BUYER_ACCESS: "moonlight",
  BACKEND_URL: "http://100.64.0.2:3000/",
  SUNSHINE_USER: "cafe",
  SUNSHINE_PASSWORD: "secret",
  STREAM_HOST: "100.64.0.9",
};

describe("the agent's settings", () => {
  it("fill in the defaults", () => {
    expect(agentSettings(complete)).toEqual({
      ok: true,
      settings: {
        backendUrl: "http://100.64.0.2:3000",
        buyerAccess: "moonlight",
        moonlightWeb: { url: "https://localhost", app: "Desktop", host: undefined, publicUrl: undefined },
        sunshine: { url: "https://localhost:47990", user: "cafe", password: "secret" },
        streamHost: "100.64.0.9",
        seller: undefined,
        timing: { intervalMs: 60_000, toleranceMs: 30_000, pairingMs: 300_000 },
        pollMs: 5_000,
      },
    });
  });

  it("take what is set", () => {
    const result = agentSettings({
      ...complete,
      SUNSHINE_URL: "https://127.0.0.1:47990",
      SELLER_ADDRESS: "addr_test1seller",
      RECEIPT_INTERVAL_SECONDS: "10",
      RECEIPT_TOLERANCE_SECONDS: "5",
      PAIRING_TIMEOUT_SECONDS: "120",
      POLL_SECONDS: "2",
    });
    expect(result).toMatchObject({
      ok: true,
      settings: {
        sunshine: { url: "https://127.0.0.1:47990" },
        seller: "addr_test1seller",
        timing: { intervalMs: 10_000, toleranceMs: 5_000, pairingMs: 120_000 },
        pollMs: 2_000,
      },
    });
  });

  it("name everything that is missing", () => {
    expect(agentSettings({ BUYER_ACCESS: "moonlight" })).toEqual({
      ok: false,
      problems: [
        "BACKEND_URL is not set",
        "SUNSHINE_USER is not set",
        "SUNSHINE_PASSWORD is not set",
        "STREAM_HOST is not set",
      ],
    });
  });

  it("refuse addresses that are not URLs and durations that are not numbers", () => {
    const result = agentSettings({
      ...complete,
      BACKEND_URL: "my-mac:3000",
      SUNSHINE_URL: "localhost",
      RECEIPT_INTERVAL_SECONDS: "a minute",
      POLL_SECONDS: "0",
    });
    expect(result).toEqual({
      ok: false,
      problems: [
        "BACKEND_URL must be an http(s) URL",
        "SUNSHINE_URL must be an http(s) URL",
        "RECEIPT_INTERVAL_SECONDS must be a number of seconds from 1 to 3600",
        "POLL_SECONDS must be a number of seconds from 1 to 3600",
      ],
    });
  });

  describe("for playing in the browser", () => {
    const browser = { BACKEND_URL: "http://100.64.0.2:3000" };

    it("are the default, and need nothing of Sunshine or Moonlight", () => {
      expect(agentSettings(browser)).toMatchObject({
        ok: true,
        settings: {
          buyerAccess: "browser",
          moonlightWeb: { url: "https://localhost", app: "Desktop", host: undefined, publicUrl: undefined },
          streamHost: "",
        },
      });
    });

    it("take MoonlightWeb's address, app and host, and the address buyers open", () => {
      const result = agentSettings({
        ...browser,
        BUYER_ACCESS: "browser",
        MOONLIGHTWEB_URL: "https://127.0.0.1:8443/",
        MOONLIGHTWEB_APP: "Steam Big Picture",
        MOONLIGHTWEB_HOST: "CAFE-T4",
        PUBLIC_PLAY_URL: "https://100.64.0.9:8443/",
      });
      expect(result).toMatchObject({
        ok: true,
        settings: {
          moonlightWeb: {
            url: "https://127.0.0.1:8443",
            app: "Steam Big Picture",
            host: "CAFE-T4",
            publicUrl: "https://100.64.0.9:8443",
          },
        },
      });
    });

    it("refuse a MoonlightWeb on another machine: it only obeys callers on its own", () => {
      for (const url of ["https://100.64.0.9:8443", "https://cafe-t4.tailnet.ts.net", "https://localhost.example"]) {
        expect(agentSettings({ ...browser, MOONLIGHTWEB_URL: url })).toEqual({
          ok: false,
          problems: ["MOONLIGHTWEB_URL must be this machine's own address, https://localhost with its port"],
        });
      }
    });

    it("refuse an address for buyers that is not a URL", () => {
      expect(agentSettings({ ...browser, PUBLIC_PLAY_URL: "100.64.0.9:8443" })).toEqual({
        ok: false,
        problems: ["PUBLIC_PLAY_URL must be an http(s) URL"],
      });
    });
  });

  it("refuse a way in that does not exist", () => {
    expect(agentSettings({ BACKEND_URL: "http://localhost:3000", BUYER_ACCESS: "vnc" })).toEqual({
      ok: false,
      problems: ['BUYER_ACCESS must be "browser" or "moonlight"'],
    });
  });
});
