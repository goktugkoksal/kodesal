import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, win32 } from "node:path";

import type { BuyerAccess } from "./access.js";
import { activeUser } from "./games.js";

// On a machine that is rented out as a Steam machine, a buyer signs in to
// Steam with their own account. When their session ends, that account must
// not be there for the next buyer: Steam is closed and every login it
// remembers is removed. The seller's games and their settings stay; games
// the buyer added are removed after the sign-out (games.ts).
//
// Where Steam for Windows keeps a login:
//   <Steam>\config\loginusers.vdf            the accounts it offers at sign-in
//   <Steam>\config\config.vdf                "Accounts" and, in older clients, "ConnectCache" (login tokens)
//   %LOCALAPPDATA%\Steam\local.vdf           "ConnectCache" of current clients
//   %LOCALAPPDATA%\Steam\htmlcache           the cookies of its store and community pages
//   HKCU\Software\Valve\Steam                AutoLoginUser, RememberPassword
//   HKCU\Software\Valve\Steam\ActiveProcess  ActiveUser: the account signed in right now, 0 for none
//
// The agent runs as SYSTEM, not as the account that plays, so it is told that
// account's profile folder and SID and reaches its registry under HKEY_USERS.
//
// Done is "Steam remembers nobody", not "every Steam process died". When
// nobody is signed in there is nothing to do and Steam is left as it is.
// Otherwise Steam has to be closed first, because a running Steam writes its
// logins back when it exits. On a Steam-only machine the account's shell
// starts Steam again as soon as it is gone, so the agent first puts a pause
// file where that shell looks: while the file is there the shell asks Steam
// to close ("steam.exe -shutdown", in the account's own session) and does not
// start it again. Only a Steam that is still there after fifteen seconds is
// killed, and only steam.exe: its helpers exit with it.
//
// A game the buyer left running holds its files open and would keep them from
// being removed, so before all of this every process started from a Steam
// library's steamapps\common is asked to close, and killed after ten seconds.
// That is done only after a buyer was on the machine.

/** What signing out needs of the machine; faked in tests. */
export type SteamSystem = {
  /** Whether steam.exe is running. */
  steamRunning(): Promise<boolean>;
  /** Close steam.exe by force. Not finding it running is fine. */
  killSteam(): Promise<void>;
  sleep(ms: number): Promise<void>;
  /** A file's text, or undefined when there is none. */
  read(path: string): Promise<string | undefined>;
  /** Write a file, making its folder when that is missing. */
  write(path: string, text: string): Promise<void>;
  /** Remove a file or a folder. Not finding it is fine. */
  remove(path: string): Promise<void>;
  /** A registry value as text (a number as Windows prints it, e.g. 0x1), or undefined when there is none. */
  readRegistry(key: string, name: string): Promise<string | undefined>;
  /** A text value, or a number (DWORD). */
  setRegistry(key: string, name: string, value: string | number): Promise<void>;
  /** Every running process whose program file is known. */
  processes(): Promise<RunningProcess[]>;
  /** Ask a process to close, or with `force` end it and what it started. Not finding it is fine. */
  closeProcess(pid: number, force: boolean): Promise<void>;
};

export type RunningProcess = { pid: number; path: string };

/** How a sign-out went: nobody was signed in, or Steam closed by itself, or it had to be killed. */
export type SignOutResult = "nobody" | "closed" | "killed";

export type SteamPlaces = {
  /** Where Steam is installed. */
  steamDir: string;
  /** The profile folder of the account that plays, e.g. C:\Users\player. */
  profileDir: string;
  /** That account's SID, for its registry. */
  userSid: string;
  /** The file that, while it is there, has the account's shell close Steam and keep it closed. */
  pauseFile: string;
};

/** Where the pause file is unless STEAM_PAUSE says otherwise; the setup script uses the same place. */
export const STEAM_PAUSE_FILE = "C:\\ProgramData\\kodesal-steam\\pause";

/** How long Steam is given to close by itself before it is killed. */
const SHUTDOWN_WAIT_MS = 15_000;
/** How long a running game is given to close by itself before it is killed. */
const GAME_CLOSE_WAIT_MS = 10_000;
/** How long a killed Steam is given to be gone. */
const KILL_WAIT_MS = 5_000;
const POLL_MS = 500;

/** Whether loginusers.vdf, Steam's list of the accounts it offers at sign-in, names any. */
export function hasAccounts(loginusers: string | undefined): boolean {
  // `"users" { }` holds no account; every account is a block inside it.
  return (loginusers?.split("{").length ?? 0) > 2;
}

/** What `processes` prints, one process per line as `<pid>|<program file>`, as a list. */
export function parseProcesses(printed: string): RunningProcess[] {
  return printed.split(/\r?\n/).flatMap((line) => {
    const match = /^\s*(\d+)\|(.+?)\s*$/.exec(line);
    return match === null ? [] : [{ pid: Number(match[1]), path: match[2]! }];
  });
}

/** The processes whose program file is in a game's folder of one of the Steam libraries. */
export function gamesAmong(processes: RunningProcess[], libraries: string[]): RunningProcess[] {
  const folders = libraries.map((library) => `${win32.join(library, "steamapps", "common").toLowerCase()}\\`);
  return processes.filter(({ path }) => folders.some((folder) => win32.normalize(path).toLowerCase().startsWith(folder)));
}

/**
 * Whether a `taskkill /F /IM steam.exe` that answered `code` with `output`
 * left no steam.exe: it closed it, or there was none to close.
 */
export function killed(code: number, output: string): boolean {
  return code === 0 || code === 128 || /not found|no running instance/i.test(output);
}

/**
 * `text` without the block `"key" { … }`, wherever it is nested. Text-level,
 * so that the rest of the file stays byte for byte what Steam wrote.
 */
export function removeVdfBlock(text: string, key: string): string {
  const wanted = key.toLowerCase();
  let out = "";
  let i = 0;
  let copied = 0;
  // A string token starting at `at` (which is a quote): where it ends, and its text.
  const string = (at: number): { end: number; value: string } => {
    let j = at + 1;
    while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
    return { end: Math.min(j + 1, text.length), value: text.slice(at + 1, j) };
  };
  const skipSpace = (at: number) => {
    let j = at;
    while (j < text.length && /\s/.test(text[j]!)) j++;
    return j;
  };
  // Whether the next string is a key: in VDF, strings alternate key, value
  // inside a block, and a block's `{` takes the place of a value.
  let expectKey = true;
  while (i < text.length) {
    const char = text[i]!;
    if (char === '"') {
      const token = string(i);
      const after = skipSpace(token.end);
      if (expectKey && text[after] === "{" && token.value.toLowerCase() === wanted) {
        // Find the brace that closes this block.
        let depth = 0;
        let j = after;
        for (; j < text.length; j++) {
          if (text[j] === '"') {
            j = string(j).end - 1;
          } else if (text[j] === "{") {
            depth++;
          } else if (text[j] === "}") {
            depth--;
            if (depth === 0) break;
          }
        }
        // Drop the block with the white space before it.
        out += text.slice(copied, i).replace(/[ \t]*$/, "").replace(/\r?\n$/, "");
        i = Math.min(j + 1, text.length);
        copied = i;
        expectKey = true;
        continue;
      }
      expectKey = text[after] === "{" ? true : !expectKey;
      i = token.end;
    } else {
      if (char === "{" || char === "}") expectKey = true;
      i++;
    }
  }
  return out + text.slice(copied);
}

export class SteamSignOut {
  constructor(
    private readonly system: SteamSystem,
    private readonly places: SteamPlaces,
  ) {}

  private get key() {
    return `HKU\\${this.places.userSid}\\Software\\Valve\\Steam`;
  }

  /** Whether Steam remembers anybody: an account in its list, one it signs in by itself, or a kept password. */
  async signedIn(): Promise<boolean> {
    const { system } = this;
    const unreadable = () => undefined;
    const users = await system.read(win32.join(this.places.steamDir, "config", "loginusers.vdf")).catch(unreadable);
    if (hasAccounts(users)) return true;
    const auto = await system.readRegistry(this.key, "AutoLoginUser").catch(unreadable);
    if ((auto ?? "").trim() !== "") return true;
    const remember = await system.readRegistry(this.key, "RememberPassword").catch(unreadable);
    return Number(remember ?? 0) !== 0;
  }

  /** Wait for steam.exe to be gone, `ms` at most. Resolves to whether it is. */
  private async gone(ms: number): Promise<boolean> {
    for (let waited = 0; ; waited += POLL_MS) {
      // A check that cannot be made counts as "still there".
      if (!(await this.system.steamRunning().catch(() => true))) return true;
      if (waited >= ms) return false;
      await this.system.sleep(POLL_MS);
    }
  }

  /** Whether somebody is signed in to Steam right now, as Steam itself says in the registry. */
  async activeUser(): Promise<boolean> {
    return activeUser(await this.system.readRegistry(`${this.key}\\ActiveProcess`, "ActiveUser"));
  }

  /**
   * Close every game running from one of the Steam libraries: asked first,
   * killed after ten seconds. Resolves to how many processes there were and
   * how many of them had to be killed. Throws when the processes cannot be
   * listed.
   */
  async closeGames(libraries: string[]): Promise<{ found: number; killed: number }> {
    const { system } = this;
    const running = async () => gamesAmong(await system.processes(), libraries);
    let games = await running();
    const found = games.length;
    if (found === 0) return { found: 0, killed: 0 };
    for (const { pid } of games) await system.closeProcess(pid, false).catch(() => undefined);
    for (let waited = 0; waited < GAME_CLOSE_WAIT_MS; waited += POLL_MS) {
      await system.sleep(POLL_MS);
      games = await running();
      if (games.length === 0) return { found, killed: 0 };
    }
    for (const { pid } of games) await system.closeProcess(pid, true).catch(() => undefined);
    return { found, killed: games.length };
  }

  /**
   * Forget every login, closing Steam for it when there is one. Throws, naming
   * what failed, unless nobody is left signed in. `then` is run once nobody is
   * signed in any more, while Steam is still held closed if it had to be.
   * With `close`, Steam is closed for `then` also when nobody is signed in: a
   * running Steam writes back what it knows of its libraries.
   */
  async run(then?: () => Promise<void>, close = false): Promise<SignOutResult> {
    // Signed in right now without being remembered counts as well.
    const anybody = (await this.signedIn()) || (await this.activeUser().catch(() => false));
    if (!anybody && !close) {
      await then?.();
      return "nobody";
    }
    const { system } = this;
    const { pauseFile } = this.places;
    // Without the pause Steam is still closed below; it only comes back sooner.
    await system.write(pauseFile, "").catch(() => undefined);
    try {
      let result: SignOutResult = "closed";
      if (!(await this.gone(SHUTDOWN_WAIT_MS))) {
        // What the kill answers does not matter, only whether Steam is gone.
        await system.killSteam().catch(() => undefined);
        if (!(await this.gone(KILL_WAIT_MS))) throw new Error("Steam sign-out: Steam is still running");
        result = "killed";
      }
      await this.forget();
      await then?.();
      return result;
    } finally {
      // Steam may start again: by now at its sign-in screen.
      await system.remove(pauseFile).catch(() => undefined);
    }
  }

  /** Remove every login a closed Steam keeps. */
  private async forget(): Promise<void> {
    const { system, key } = this;
    const { steamDir, profileDir } = this.places;
    // Windows paths whatever this code runs on.
    const local = win32.join(profileDir, "AppData", "Local", "Steam");
    const config = win32.join(steamDir, "config", "config.vdf");
    const failures: string[] = [];
    const attempt = async (step: () => Promise<void>) => {
      try {
        await step();
      } catch (error) {
        failures.push((error as Error).message);
      }
    };
    // What a Steam that starts again reads first goes first.
    await attempt(() => system.setRegistry(key, "AutoLoginUser", ""));
    await attempt(() => system.setRegistry(key, "RememberPassword", 0));
    await attempt(() => system.remove(win32.join(steamDir, "config", "loginusers.vdf")));
    await attempt(() => system.remove(win32.join(local, "local.vdf")));
    await attempt(async () => {
      const text = await system.read(config);
      if (text === undefined) return;
      const cleared = removeVdfBlock(removeVdfBlock(text, "ConnectCache"), "Accounts");
      if (cleared !== text) await system.write(config, cleared);
    });
    await attempt(() => system.remove(win32.join(local, "htmlcache")));
    // A Steam that was killed leaves the account it had signed in named here.
    await system.setRegistry(`${key}\\ActiveProcess`, "ActiveUser", 0).catch(() => undefined);
    if (failures.length > 0) throw new Error(`Steam sign-out: ${failures.join("; ")}`);
  }
}

/**
 * `access`, with the buyer signed out of Steam whenever a session is closed.
 * A close is not done until the sign-out is: the agent lets no next buyer in
 * before that, as with a stream it could not stop. How each sign-out went is
 * logged, every time.
 */
export function withSteamSignOut(
  access: BuyerAccess,
  steam: SteamSignOut,
  games?: {
    /** A buyer is about to be let onto the machine; throws when they must not be. */
    letIn(session: string): void;
    /** Whether a buyer was let in whose downloads are not removed yet. */
    owed(): boolean;
    /** The Steam library folders there are. */
    libraries(): string[];
    /** Remove what buyers added to Steam's libraries; never throws. */
    clean(): Promise<void>;
  },
  log: (line: string) => void = () => undefined,
): BuyerAccess {
  // The session that is on the machine, as far as this process let it in.
  let holder: string | undefined;
  const why = (error: unknown) => ((error as Error).message ?? "").split(/\r?\n/)[0]!.slice(0, 200);
  return {
    mode: access.mode,
    wantsScreen: access.wantsScreen,
    version: () => access.version(),
    joined: () => access.joined(),
    pair: (pin, clientName) => access.pair(pin, clientName),
    invite(session) {
      // Before anything else: a buyer who must not be let in gets no invitation.
      games?.letIn(session.session);
      holder = session.session;
      return access.invite(session);
    },
    async close(session) {
      const id = session.slice(0, 8);
      // A close that comes late for an earlier session: the Steam that runs
      // now is a newer buyer's, and so is what it downloads.
      const late = holder !== undefined && holder !== session;
      let failure: unknown;
      try {
        await access.close(session);
      } catch (error) {
        failure = error;
      }
      if (late) {
        log(`${id}: Steam sign-out: left to the session that is on the machine now`);
      } else {
        // Only after a buyer: the seller's own game is not closed under them.
        const owed = games?.owed() === true;
        if (owed) {
          try {
            const { found, killed } = await steam.closeGames(games!.libraries());
            if (found > 0) {
              log(`${id}: Steam: closed ${found} running game process(es) before the sign-out${killed > 0 ? `; ${killed} did not close in ten seconds and were killed` : ""}`);
            }
          } catch (error) {
            log(`${id}: Steam: running games could not be looked for: ${why(error)}`);
          }
        }
        try {
          // After the sign-out, with Steam closed: a Steam that runs goes on
          // downloading and writes back what it knows of its libraries.
          const result = await steam.run(games && (() => games.clean()), owed);
          log(
            result === "nobody"
              ? `${id}: Steam sign-out: nobody was signed in, Steam is left as it is`
              : `${id}: Steam sign-out: done, Steam ${result === "killed" ? "had to be killed" : "closed by itself"} and remembers nobody now`,
          );
        } catch (error) {
          log(`${id}: Steam sign-out: failed, ${why(error).replace(/^Steam sign-out: /, "")}`);
          failure ??= error;
        }
      }
      if (failure !== undefined) throw failure;
    },
  };
}

const run = (file: string, args: string[]) =>
  new Promise<{ code: number; output: string }>((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: 30_000 }, (error, stdout, stderr) => {
      const code = error === null ? 0 : typeof error.code === "number" ? error.code : 1;
      resolve({ code, output: `${stdout}${stderr}`.trim() });
    });
  });

/** Every process with its program file, one per line as `<pid>|<path>`. */
const PROCESS_QUERY =
  "Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath } | ForEach-Object { '{0}|{1}' -f $_.ProcessId, $_.ExecutablePath }";

/** The machine itself (Windows). */
export const windowsSteamSystem: SteamSystem = {
  async steamRunning() {
    const { code, output } = await run("tasklist.exe", ["/FI", "IMAGENAME eq steam.exe", "/FO", "CSV", "/NH"]);
    if (code !== 0) throw new Error(`tasklist answered ${code}`);
    return /"steam\.exe"/i.test(output);
  },
  async killSteam() {
    // Only steam.exe, and not its tree: its helpers exit with it, and
    // Windows refuses to have them killed one by one.
    const { code, output } = await run("taskkill.exe", ["/F", "/IM", "steam.exe"]);
    if (!killed(code, output)) throw new Error(`taskkill answered ${code}`);
  },
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  async read(path) {
    try {
      return await readFile(path, "utf-8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  },
  async write(path, text) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text, "utf-8");
  },
  remove: (path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }),
  async readRegistry(key, name) {
    const { code, output } = await run("reg.exe", ["query", key, "/v", name]);
    // No such key or value.
    if (code !== 0) return undefined;
    const line = output.split(/\r?\n/).find((text) => text.trim().toLowerCase().startsWith(name.toLowerCase()));
    return line?.trim().split(/\s+REG_\w+\s*/)[1]?.trim() ?? "";
  },
  async processes() {
    const { code, output } = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", PROCESS_QUERY]);
    if (code !== 0) throw new Error(`the process list answered ${code}`);
    return parseProcesses(output);
  },
  async closeProcess(pid, force) {
    // Without /F a process is asked to close; with it, it and what it started are ended.
    const { code, output } = await run("taskkill.exe", force ? ["/F", "/T", "/PID", String(pid)] : ["/PID", String(pid)]);
    if (!killed(code, output)) throw new Error(`taskkill answered ${code}`);
  },
  async setRegistry(key, name, value) {
    const type = typeof value === "number" ? "REG_DWORD" : "REG_SZ";
    const { code, output } = await run("reg.exe", ["add", key, "/v", name, "/t", type, "/d", String(value), "/f"]);
    if (code !== 0) throw new Error(`reg add ${name} answered ${code}: ${output.split(/\r?\n/)[0]!.slice(0, 80)}`);
  },
};

