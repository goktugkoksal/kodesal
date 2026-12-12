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
        steamOnly: undefined,
        display: undefined,
        moonlightWeb: { url: "https://localhost", app: undefined, host: undefined, publicUrl: undefined },
        sunshine: { url: "https://localhost:47990", user: "cafe", password: "secret" },
        streamHost: "100.64.0.9",
        marketUrl: "http://100.64.0.2:3000",
        listing: { city: undefined, country: undefined, steamDir: undefined },
        stateFile: ".agent-state.json",
        timing: { intervalMs: 60_000, toleranceMs: 150_000, pairingMs: 300_000 },
        pollMs: 15_000,
      },
    });
  });

  it("take what is set", () => {
    const result = agentSettings({
      ...complete,
      SUNSHINE_URL: "https://127.0.0.1:47990",
      MARKET_URL: "https://cafe.example/",
      LISTING_CITY: "Izmir",
      LISTING_COUNTRY: "Türkiye",
      STEAM_DIR: "E:\\Steam",
      AGENT_STATE_FILE: "C:\\ProgramData\\kodesal\\state.json",
      RECEIPT_INTERVAL_SECONDS: "10",
      RECEIPT_TOLERANCE_SECONDS: "5",
      PAIRING_TIMEOUT_SECONDS: "120",
      POLL_SECONDS: "2",
    });
    expect(result).toMatchObject({
      ok: true,
      settings: {
        sunshine: { url: "https://127.0.0.1:47990" },
        marketUrl: "https://cafe.example",
        listing: { city: "Izmir", country: "Türkiye", steamDir: "E:\\Steam" },
        stateFile: "C:\\ProgramData\\kodesal\\state.json",
        timing: { intervalMs: 10_000, toleranceMs: 5_000, pairingMs: 120_000 },
        pollMs: 2_000,
      },
    });
  });

  it("know a Steam-only machine by the account that plays on it", () => {
    const result = agentSettings({
      ...complete,
      STEAM_ONLY: "1",
      STREAM_USER_SID: "S-1-5-21-111-222-333-1001",
      STREAM_USER_PROFILE: "C:\\Users\\player",
    });
    expect(result).toMatchObject({
      ok: true,
      settings: {
        steamOnly: {
          userSid: "S-1-5-21-111-222-333-1001",
          profileDir: "C:\\Users\\player",
          pauseFile: "C:\\ProgramData\\kodesal-steam\\pause",
        },
      },
    });
    expect(
      agentSettings({
        ...complete,
        STEAM_ONLY: "1",
        STREAM_USER_SID: "S-1-5-21-111-222-333-1001",
        STREAM_USER_PROFILE: "C:\\Users\\player",
        STEAM_PAUSE: "D:\\cafe\\pause",
      }),
    ).toMatchObject({ settings: { steamOnly: { pauseFile: "D:\\cafe\\pause" } } });
  });

  it("refuse a Steam-only machine that does not say whose Steam to sign out", () => {
    expect(agentSettings({ ...complete, STEAM_ONLY: "1" })).toMatchObject({
      ok: false,
      problems: [expect.stringMatching(/STEAM_ONLY needs STREAM_USER_SID and STREAM_USER_PROFILE/)],
    });
    expect(agentSettings({ ...complete, STEAM_ONLY: "1", STREAM_USER_SID: "Administrator", STREAM_USER_PROFILE: "C:\\Users\\a" })).toMatchObject({
      ok: false,
    });
  });

  it("take the task and folder the display's mode is changed through, for a machine played in the browser", () => {
    const browser = { BACKEND_URL: complete.BACKEND_URL };
    const both = { DISPLAY_TASK: "Kodesal Display Mode", DISPLAY_DIR: "C:\\ProgramData\\kodesal-display" };
    expect(agentSettings({ ...browser, BUYER_ACCESS: "browser", ...both })).toMatchObject({
      ok: true,
      settings: { display: { task: "Kodesal Display Mode", dir: "C:\\ProgramData\\kodesal-display", maxLines: 1200 } },
    });
    expect(agentSettings({ ...browser, BUYER_ACCESS: "browser", ...both, STREAM_MAX_LINES: "1440" })).toMatchObject({
      ok: true,
      settings: { display: { maxLines: 1440 } },
    });
    for (const bad of ["0", "480", "1200.5", "many", "9000"]) {
      expect(agentSettings({ ...browser, BUYER_ACCESS: "browser", ...both, STREAM_MAX_LINES: bad })).toMatchObject({
        ok: false,
        problems: [expect.stringMatching(/STREAM_MAX_LINES/)],
      });
    }
    expect(agentSettings({ ...browser, BUYER_ACCESS: "browser" })).toMatchObject({ ok: true, settings: { display: undefined } });
    // Moonlight sets the host's mode itself.
    expect(agentSettings({ ...complete, BUYER_ACCESS: "moonlight", ...both })).toMatchObject({
      ok: true,
      settings: { display: undefined },
    });
  });

  it("refuse a display task without its folder, or the folder without the task", () => {
    expect(agentSettings({ ...complete, DISPLAY_TASK: "Kodesal Display Mode" })).toMatchObject({
      ok: false,
      problems: [expect.stringMatching(/DISPLAY_TASK and DISPLAY_DIR go together/)],
    });
    expect(agentSettings({ ...complete, DISPLAY_DIR: "C:\\x" })).toMatchObject({ ok: false });
  });

  it("want a city and a country together", () => {
    const result = agentSettings({ ...complete, LISTING_CITY: "Izmir" });
    expect(result).toEqual({ ok: false, problems: ["LISTING_CITY and LISTING_COUNTRY go together: set both or neither"] });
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
          steamOnly: undefined,
          moonlightWeb: { url: "https://localhost", app: undefined, host: undefined, publicUrl: undefined },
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
