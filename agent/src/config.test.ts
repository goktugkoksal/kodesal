import { describe, expect, it } from "vitest";

import { agentSettings } from "./config.js";

const complete = {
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
    expect(agentSettings({})).toEqual({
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
});
