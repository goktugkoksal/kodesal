import { describe, expect, it } from "vitest";

import {
  bootstrapBusy,
  notReadyBecause,
  parseTasklist,
  steamFacts,
  SteamReadiness,
  type ReadySystem,
  type SteamFacts,
} from "./steamready.js";

const STEAM = "C:\\Program Files (x86)\\Steam";

const line = (text: string) => `[2026-12-01 10:00:00] ${text}`;
const log = (...texts: string[]) => texts.map(line).join("\r\n") + "\r\n";

// The first install that got stuck in an account that is not an administrator.
const STUCK = log(
  "Startup - updater built Nov 20 2026 18:01:02",
  "Checking for update on startup",
  "Checking for available updates...",
  "Downloading manifest: client-download.steampowered.com/client/steam_client_win32",
  "Download complete.",
  "Package file tenfoot_misc_all.zip.vz.0123 missing or incorrect size",
);
const UPDATED = log(
  "Startup - updater built Nov 20 2026 18:01:02",
  "Checking for update on startup",
  "Checking for available updates...",
  "Downloading update (120,456 of 120,456 KB)...",
  "Download complete.",
  "Extracting package...",
  "Installing update...",
  "Cleaning up...",
  "Update complete, launching...",
  "Startup - updater built Nov 20 2026 18:01:02",
  "Checking for update on startup",
  "Checking for available updates...",
  "Download complete.",
  "Nothing to do",
  "Verifying installation...",
  "Performing checksum verification of executable files",
  "Verification complete",
);

const READY: SteamFacts = {
  clientInstalled: true,
  steamUi: true,
  bootstrapLog: UPDATED,
  running: ["system", "steam.exe", "steamwebhelper.exe"],
};

describe("whether Steam's bootstrap log ends in a step under way", () => {
  it("is so for the first install that got stuck", () => {
    expect(bootstrapBusy(STUCK)).toBe(true);
  });

  it("is not so once an update is complete and verified", () => {
    expect(bootstrapBusy(UPDATED)).toBe(false);
    expect(bootstrapBusy(log("Update complete, launching..."))).toBe(false);
  });

  it("is so while an update downloads, is extracted or is installed", () => {
    expect(bootstrapBusy(UPDATED + log("Background update loop checking for update. . .", "Checking for available updates..."))).toBe(true);
    expect(bootstrapBusy(UPDATED + log("Downloading update (1,024 of 9,999 KB)..."))).toBe(true);
    expect(bootstrapBusy(UPDATED + log("Extracting package..."))).toBe(true);
    expect(bootstrapBusy(UPDATED + log("Installing update..."))).toBe(true);
  });

  it("goes by the last line that tells where Steam is, not by lines that tell nothing", () => {
    expect(bootstrapBusy(UPDATED + log("Opted-in Controller State: 0", "Steam client process exited"))).toBe(false);
    expect(bootstrapBusy(STUCK + log("Opted-in Controller State: 0"))).toBe(true);
  });

  it("is not so without a log, or with an empty one", () => {
    expect(bootstrapBusy(undefined)).toBe(false);
    expect(bootstrapBusy("")).toBe(false);
  });
});

describe("why Steam is not ready for a buyer", () => {
  it("is nothing when the client is installed, not updating and running with its web helper", () => {
    expect(notReadyBecause(READY)).toBeUndefined();
  });

  it("is that the client is not installed while a file of it is missing", () => {
    expect(notReadyBecause({ ...READY, clientInstalled: false })).toBe("Steam's client is not installed yet");
    expect(notReadyBecause({ ...READY, steamUi: false })).toBe("Steam's client is not installed yet");
  });

  it("is an update under way", () => {
    expect(notReadyBecause({ ...READY, bootstrapLog: STUCK })).toBe("Steam is updating");
  });

  it("is Steam not running, or its web helper not started yet", () => {
    expect(notReadyBecause({ ...READY, running: ["system"] })).toBe("Steam is not running");
    expect(notReadyBecause({ ...READY, running: ["steam.exe"] })).toBe("Steam is still starting");
  });
});

class FakeMachine implements ReadySystem {
  files = new Map<string, string>([
    [`${STEAM}\\package\\steam_client_win32.installed`, ""],
    [`${STEAM}\\steamui.dll`, ""],
    [`${STEAM}\\logs\\bootstrap_log.txt`, UPDATED],
  ]);
  processes = ["steam.exe", "steamwebhelper.exe"];
  looks = 0;
  broken = false;

  async exists(path: string) {
    return this.files.has(path);
  }
  async tail(path: string, bytes: number) {
    return this.files.get(path)?.slice(-bytes);
  }
  async running() {
    this.looks++;
    if (this.broken) throw new Error("tasklist answered 1");
    return this.processes;
  }
}

describe("looking at Steam on the machine", () => {
  it("reads the client's files, the end of the bootstrap log and the running programs", async () => {
    const machine = new FakeMachine();
    expect(await steamFacts(machine, STEAM)).toEqual({ ...READY, running: ["steam.exe", "steamwebhelper.exe"] });
    machine.files.clear();
    expect(await steamFacts(machine, STEAM)).toMatchObject({ clientInstalled: false, steamUi: false, bootstrapLog: undefined });
  });

  it("logs one line each time the answer changes, and looks again only after ten seconds", async () => {
    const machine = new FakeMachine();
    const lines: string[] = [];
    let now = 0;
    const readiness = new SteamReadiness(machine, STEAM, (text) => lines.push(text), () => now);

    machine.files.set(`${STEAM}\\logs\\bootstrap_log.txt`, STUCK);
    expect(await readiness.notReady()).toBe("Steam is updating");
    now = 5_000;
    machine.files.set(`${STEAM}\\logs\\bootstrap_log.txt`, UPDATED);
    expect(await readiness.notReady()).toBe("Steam is updating");
    expect(machine.looks).toBe(1);
    now = 10_000;
    expect(await readiness.notReady()).toBeUndefined();
    now = 20_000;
    expect(await readiness.notReady()).toBeUndefined();
    expect(lines).toEqual([
      'Steam is updating: the listing shows "Starting up" until Steam is ready.',
      "Steam is ready: the machine can be rented.",
    ]);
  });

  it("counts a look that fails as not ready", async () => {
    const machine = new FakeMachine();
    machine.broken = true;
    const readiness = new SteamReadiness(machine, STEAM, () => {}, () => 0);
    expect(await readiness.notReady()).toMatch(/^Steam could not be looked at \(tasklist answered 1\)/);
  });
});

describe("what tasklist prints", () => {
  it("is read as program names in lower case", () => {
    const printed = [
      '"System Idle Process","0","Services","0","8 K"',
      '"steam.exe","4120","Console","1","98,304 K"',
      '"steamwebhelper.exe","5232","Console","1","120,004 K"',
      "",
      "INFO: No tasks are running which match the specified criteria.",
    ].join("\r\n");
    expect(parseTasklist(printed)).toEqual(["system idle process", "steam.exe", "steamwebhelper.exe"]);
  });
});
