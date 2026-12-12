import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// The games Steam has installed on this machine, read from Steam's own
// files: steamapps/libraryfolders.vdf names every library folder, and each
// installed app has a steamapps/appmanifest_<appid>.acf in its library. Both
// are in Valve's text KeyValues format.

export type SteamGame = { appId: number; name: string };

type Node = { [key: string]: string | Node };

/**
 * Parse Valve KeyValues text: "key" "value" pairs and "key" { nested }.
 * Keys are lowercased, since Steam's own casing has changed over time.
 * Anything malformed ends the parse with what was read so far.
 */
export function parseVdf(text: string): Node {
  let at = 0;
  const token = (): string | undefined => {
    for (;;) {
      while (at < text.length && /\s/.test(text[at]!)) at += 1;
      if (text.startsWith("//", at)) {
        while (at < text.length && text[at] !== "\n") at += 1;
        continue;
      }
      break;
    }
    if (at >= text.length) return undefined;
    const first = text[at]!;
    if (first === "{" || first === "}") {
      at += 1;
      return first;
    }
    if (first !== '"') {
      const start = at;
      while (at < text.length && !/[\s{}"]/.test(text[at]!)) at += 1;
      return `"${text.slice(start, at)}`;
    }
    let value = "";
    at += 1;
    while (at < text.length && text[at] !== '"') {
      if (text[at] === "\\" && at + 1 < text.length) {
        const escaped = text[at + 1]!;
        value += escaped === "n" ? "\n" : escaped === "t" ? "\t" : escaped;
        at += 2;
      } else {
        value += text[at];
        at += 1;
      }
    }
    at += 1;
    // Marked, so that a string that reads "{" is not taken for a brace.
    return `"${value}`;
  };
  const object = (): Node => {
    const node: Node = {};
    for (;;) {
      const key = token();
      if (key === undefined || key === "}" || key === "{") return node;
      const value = token();
      if (value === undefined || value === "}") return node;
      node[key.slice(1).toLowerCase()] = value === "{" ? object() : value.slice(1);
    }
  };
  return object();
}

/** The library folders a libraryfolders.vdf names, in both formats Steam has written. */
export function libraryPaths(vdf: string): string[] {
  const root = parseVdf(vdf).libraryfolders;
  if (root === undefined || typeof root === "string") return [];
  const paths: string[] = [];
  for (const [key, value] of Object.entries(root)) {
    if (!/^\d+$/.test(key)) continue;
    const path = typeof value === "string" ? value : value.path;
    if (typeof path === "string" && path !== "") paths.push(path);
  }
  return paths;
}

/** Apps Steam installs next to games, which nobody rents a machine for. */
const NOT_A_GAME = /^(Steamworks Common Redistributables|Steam Linux Runtime|Proton\b|SteamVR$)/i;

/** The game an appmanifest describes, when it is one and fully installed. */
export function installedGame(acf: string): SteamGame | undefined {
  const state = parseVdf(acf).appstate;
  if (state === undefined || typeof state === "string") return undefined;
  const appId = Number(state.appid);
  const name = typeof state.name === "string" ? state.name.trim() : "";
  // StateFlags bit 4: fully installed. Others mean downloading or updating.
  const installed = (Number(state.stateflags) & 4) !== 0;
  if (!Number.isInteger(appId) || appId < 1 || name === "" || !installed || NOT_A_GAME.test(name)) return undefined;
  return { appId, name: name.slice(0, 120) };
}

/** Where Steam is usually installed on this kind of system. */
export function usualSteamDirs(platform = process.platform, home = homedir()): string[] {
  if (platform === "win32") return ["C:\\Program Files (x86)\\Steam", "C:\\Program Files\\Steam"];
  if (platform === "darwin") return [join(home, "Library/Application Support/Steam")];
  return [join(home, ".steam/steam"), join(home, ".local/share/Steam")];
}

/**
 * The Steam library folders reachable from `steamDirs`: each one that has a
 * steamapps folder, and every folder its libraryfolders.vdf names.
 */
export function steamLibraries(steamDirs: string[]): string[] {
  const libraries = new Set<string>();
  for (const dir of steamDirs) {
    if (!existsSync(join(dir, "steamapps"))) continue;
    libraries.add(dir);
    try {
      for (const path of libraryPaths(readFileSync(join(dir, "steamapps", "libraryfolders.vdf"), "utf-8"))) {
        libraries.add(path);
      }
    } catch {
      // A Steam that has not written the file yet has only its own folder.
    }
  }
  return [...libraries];
}

/** What names an app's manifest in a library's steamapps folder; group 1 is the app id. */
export const APP_MANIFEST = /^appmanifest_(\d+)\.acf$/i;

/**
 * Every game installed in the Steam libraries reachable from `steamDirs`,
 * by name. No Steam, or files it cannot read, means no games.
 */
export function installedGames(steamDirs: string[]): SteamGame[] {
  const libraries = steamLibraries(steamDirs);
  const games = new Map<number, SteamGame>();
  for (const library of libraries) {
    const apps = join(library, "steamapps");
    let files: string[];
    try {
      files = readdirSync(apps).filter((file) => APP_MANIFEST.test(file));
    } catch {
      continue;
    }
    for (const file of files) {
      try {
        const game = installedGame(readFileSync(join(apps, file), "utf-8"));
        if (game !== undefined) games.set(game.appId, game);
      } catch {
        // One unreadable manifest does not hide the other games.
      }
    }
  }
  return [...games.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(0, 500);
}
