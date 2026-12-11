import { execFile } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import { win32 } from "node:path";

import type { BuyerAccess } from "./access.js";

// On a machine that is rented out as a Steam machine, a buyer signs in to
// Steam with their own account. When their session ends, that account must
// not be there for the next buyer: Steam is closed and every login it
// remembers is removed. Games and their settings stay.
//
// Where Steam for Windows keeps a login:
//   <Steam>\config\loginusers.vdf            the accounts it offers at sign-in
//   <Steam>\config\config.vdf                "Accounts" and, in older clients, "ConnectCache" (login tokens)
//   %LOCALAPPDATA%\Steam\local.vdf           "ConnectCache" of current clients
//   %LOCALAPPDATA%\Steam\htmlcache           the cookies of its store and community pages
//   HKCU\Software\Valve\Steam                AutoLoginUser, RememberPassword
//
// The agent runs as SYSTEM, not as the account that plays, so it is told that
// account's profile folder and SID and reaches its registry under HKEY_USERS.

/** What signing out needs of the machine; faked in tests. */
export type SteamSystem = {
  /** Close Steam and everything it started. Not finding it running is fine. */
  stopSteam(): Promise<void>;
  /** A file's text, or undefined when there is none. */
  read(path: string): Promise<string | undefined>;
  write(path: string, text: string): Promise<void>;
  /** Remove a file or a folder. Not finding it is fine. */
  remove(path: string): Promise<void>;
  /** A text value, or a number (DWORD). */
  setRegistry(key: string, name: string, value: string | number): Promise<void>;
};

export type SteamPlaces = {
  /** Where Steam is installed. */
  steamDir: string;
  /** The profile folder of the account that plays, e.g. C:\Users\player. */
  profileDir: string;
  /** That account's SID, for its registry. */
  userSid: string;
};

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

  /** Close Steam and forget every login. Throws, naming what failed, unless all of it worked. */
  async run(): Promise<void> {
    const { system } = this;
    const { steamDir, profileDir, userSid } = this.places;
    // Windows paths whatever this code runs on.
    const local = win32.join(profileDir, "AppData", "Local", "Steam");
    const config = win32.join(steamDir, "config", "config.vdf");
    try {
      // A running Steam writes its logins back when it exits.
      await system.stopSteam();
    } catch (error) {
      throw new Error(`Steam sign-out: Steam could not be closed (${(error as Error).message})`);
    }
    const failures: string[] = [];
    const attempt = async (step: () => Promise<void>) => {
      try {
        await step();
      } catch (error) {
        failures.push((error as Error).message);
      }
    };
    // What a Steam that starts again reads first goes first: on a Steam-only
    // machine the account's shell starts it three seconds after it is closed.
    const key = `HKU\\${userSid}\\Software\\Valve\\Steam`;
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
    // Once more: a Steam that came up while this ran may have read some of
    // it. The one that starts now finds no login at all and shows its
    // sign-in screen.
    await attempt(() => system.stopSteam());
    if (failures.length > 0) throw new Error(`Steam sign-out: ${failures.join("; ")}`);
  }
}

/**
 * `access`, with the buyer signed out of Steam whenever a session is closed.
 * A close is not done until the sign-out is: the agent lets no next buyer in
 * before that, as with a stream it could not stop.
 */
export function withSteamSignOut(access: BuyerAccess, steam: SteamSignOut): BuyerAccess {
  // The session that is on the machine, as far as this process let it in.
  let holder: string | undefined;
  return {
    mode: access.mode,
    wantsScreen: access.wantsScreen,
    version: () => access.version(),
    joined: () => access.joined(),
    pair: (pin, clientName) => access.pair(pin, clientName),
    invite(session) {
      holder = session.session;
      return access.invite(session);
    },
    async close(session) {
      // A close that comes late for an earlier session: the Steam that runs
      // now is a newer buyer's.
      const late = holder !== undefined && holder !== session;
      let failure: unknown;
      try {
        await access.close(session);
      } catch (error) {
        failure = error;
      }
      if (!late) {
        try {
          await steam.run();
        } catch (error) {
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

/** The machine itself (Windows). */
export const windowsSteamSystem: SteamSystem = {
  async stopSteam() {
    for (const image of ["steam.exe", "steamwebhelper.exe"]) {
      const { code, output } = await run("taskkill.exe", ["/F", "/T", "/IM", image]);
      // 128: no such process, which is what is wanted.
      if (code !== 0 && code !== 128) throw new Error(`taskkill ${image} answered ${code}: ${output.slice(0, 200)}`);
    }
  },
  async read(path) {
    try {
      return await readFile(path, "utf-8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  },
  write: (path, text) => writeFile(path, text, "utf-8"),
  remove: (path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }),
  async setRegistry(key, name, value) {
    const type = typeof value === "number" ? "REG_DWORD" : "REG_SZ";
    const { code, output } = await run("reg.exe", ["add", key, "/v", name, "/t", type, "/d", String(value), "/f"]);
    if (code !== 0) throw new Error(`reg add ${name} answered ${code}: ${output.slice(0, 200)}`);
  },
};

