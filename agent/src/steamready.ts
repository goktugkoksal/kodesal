import { execFile } from "node:child_process";
import { open, stat } from "node:fs/promises";
import { win32 } from "node:path";

// On a Steam-only machine a buyer is let in only once Steam is ready in the
// account that plays: its client is installed, it is not updating, and it is
// running. Until then the heartbeat says "starting", the listing shows
// "Starting up" and nobody can rent it. A lock that comes anyway is accepted
// and waits; the agent gives it up after 90 seconds (agent.ts).
//
// Steam's bootstrapper writes what it does to <Steam>\logs\bootstrap_log.txt,
// one line per step, e.g.:
//   [2026-12-01 10:00:00] Startup - updater built Nov 20 2026 18:01:02
//   [2026-12-01 10:00:00] Checking for update on startup
//   [2026-12-01 10:00:00] Checking for available updates...
//   [2026-12-01 10:00:01] Downloading manifest: …/client/steam_client_win32
//   [2026-12-01 10:00:01] Package file tenfoot_misc_all.zip.… missing or incorrect size
//   [2026-12-01 10:00:09] Downloading update (40,123 of 120,456 KB)...
//   [2026-12-01 10:00:20] Extracting package...
//   [2026-12-01 10:00:25] Installing update...
//   [2026-12-01 10:00:26] Cleaning up...
//   [2026-12-01 10:00:26] Update complete, launching...
//   [2026-12-01 10:00:27] Nothing to do
//   [2026-12-01 10:00:27] Verification complete
// Steam is taken as updating when the last of these lines that says where
// it is is one of a step under way. setup-seller.ps1 reads it the same way
// (Test-SteamBootstrapBusy).

/** Lines of a step under way. */
const BUSY = [
  /checking for (available )?updates?/i,
  /downloading (manifest|update)/i,
  /package file .* missing or incorrect size/i,
  /extracting package/i,
  /installing update/i,
  /verifying installation/i,
  /performing checksum verification/i,
  /cleaning up/i,
];
/** Lines of a step finished. */
const DONE = [/nothing to do/i, /update complete/i, /verification complete/i, /up to date/i];

/** How much of the end of the bootstrap log is read. */
export const LOG_TAIL_BYTES = 64 * 1024;

/** Whether Steam's bootstrap log ends in a step under way. No log: no. */
export function bootstrapBusy(log: string | undefined): boolean {
  if (log === undefined) return false;
  const lines = log.split(/\r?\n/);
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index]!;
    if (DONE.some((done) => done.test(line))) return false;
    if (BUSY.some((busy) => busy.test(line))) return true;
  }
  return false;
}

/** What is known of Steam on the machine, to tell whether it is ready. */
export type SteamFacts = {
  /** package\steam_client_win32.installed is there. */
  clientInstalled: boolean;
  /** steamui.dll is there. */
  steamUi: boolean;
  /** The end of logs\bootstrap_log.txt, or undefined when there is none. */
  bootstrapLog: string | undefined;
  /** Program names running, lower case, e.g. "steam.exe". */
  running: string[];
};

/** Why Steam is not ready for a buyer, or undefined when it is. */
export function notReadyBecause(facts: SteamFacts): string | undefined {
  if (!facts.clientInstalled || !facts.steamUi) return "Steam's client is not installed yet";
  if (bootstrapBusy(facts.bootstrapLog)) return "Steam is updating";
  if (!facts.running.includes("steam.exe")) return "Steam is not running";
  if (!facts.running.includes("steamwebhelper.exe")) return "Steam is still starting";
  return undefined;
}

/** What reading those facts needs of the machine; faked in tests. */
export type ReadySystem = {
  exists(path: string): Promise<boolean>;
  /** The last `bytes` of a file, or undefined when there is none. */
  tail(path: string, bytes: number): Promise<string | undefined>;
  /** Program names running, lower case. */
  running(): Promise<string[]>;
};

export async function steamFacts(system: ReadySystem, steamDir: string): Promise<SteamFacts> {
  const [clientInstalled, steamUi, bootstrapLog, running] = await Promise.all([
    system.exists(win32.join(steamDir, "package", "steam_client_win32.installed")),
    system.exists(win32.join(steamDir, "steamui.dll")),
    system.tail(win32.join(steamDir, "logs", "bootstrap_log.txt"), LOG_TAIL_BYTES),
    system.running(),
  ]);
  return { clientInstalled, steamUi, bootstrapLog, running };
}

/** How long one answer is used again before the machine is looked at anew. */
const FRESH_MS = 10_000;

/**
 * Whether Steam is ready, looked at once every ten seconds at most, with one
 * line in the log each time the answer changes. A look that fails counts as
 * not ready.
 */
export class SteamReadiness {
  private last: { at: number; why: string | undefined } | undefined;
  private told: string | null = null;

  constructor(
    private readonly system: ReadySystem,
    private readonly steamDir: string,
    private readonly log: (line: string) => void,
    private readonly now: () => number = Date.now,
  ) {}

  /** Why Steam is not ready for a buyer, or undefined when it is. */
  async notReady(): Promise<string | undefined> {
    const at = this.now();
    if (this.last !== undefined && at - this.last.at < FRESH_MS) return this.last.why;
    let why: string | undefined;
    try {
      why = notReadyBecause(await steamFacts(this.system, this.steamDir));
    } catch (error) {
      why = `Steam could not be looked at (${((error as Error).message ?? "").split(/\r?\n/)[0]!.slice(0, 80)})`;
    }
    this.last = { at, why };
    const now = why ?? "";
    if (now !== this.told) {
      this.log(why === undefined ? "Steam is ready: the machine can be rented." : `${why}: the listing shows "Starting up" until Steam is ready.`);
      this.told = now;
    }
    return why;
  }
}

function run(file: string, args: string[]): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: 30_000 }, (error, stdout) => {
      const code = error === null ? 0 : typeof error.code === "number" ? error.code : 1;
      resolve({ code, output: String(stdout) });
    });
  });
}

/** What `tasklist /FO CSV /NH` prints, as program names in lower case. */
export function parseTasklist(printed: string): string[] {
  return printed.split(/\r?\n/).flatMap((line) => {
    const match = /^"([^"]+)"/.exec(line.trim());
    return match === null ? [] : [match[1]!.toLowerCase()];
  });
}

/**
 * The machine itself (Windows). Steam is looked for in every session: only
 * the account that plays runs it once the setup is done.
 */
export const windowsReadySystem: ReadySystem = {
  async exists(path) {
    try {
      await stat(path);
      return true;
    } catch {
      return false;
    }
  },
  async tail(path, bytes) {
    let file;
    try {
      file = await open(path, "r");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    try {
      const { size } = await file.stat();
      const length = Math.min(size, bytes);
      const buffer = Buffer.alloc(length);
      await file.read(buffer, 0, length, size - length);
      return buffer.toString("utf-8");
    } finally {
      await file.close();
    }
  },
  async running() {
    const { code, output } = await run("tasklist.exe", ["/FO", "CSV", "/NH"]);
    if (code !== 0) throw new Error(`tasklist answered ${code}`);
    return parseTasklist(output);
  },
};
