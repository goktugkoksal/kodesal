import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { APP_MANIFEST, installedGames, parseVdf, steamLibraries, type SteamGame } from "./steam.js";

// A Steam-only machine is rented with the games its seller installed, and
// with nothing else.
//
//   The seller's list   Every app that has a manifest in a Steam library when
//                       no buyer is on the machine, with the library folders,
//                       kept in the agent's state file. It is taken anew only
//                       while no session runs, or by `npm start apps`: never
//                       while a buyer's downloads could be taken for the
//                       seller's.
//   Picking a game      A buyer may pick one of those games before renting.
//                       The pick comes signed with the session key; one that
//                       is not installed and on the list is ignored. Once the
//                       buyer has signed in to Steam, the game is started for
//                       them, once per session.
//   No new games        When a session ends and the buyer is signed out of
//                       Steam, every app that is not on the list is removed:
//                       its manifest, its folder under steamapps\common and
//                       its download. What is on the list is never touched,
//                       so updates to those games stay.

/** The seller's list: what Steam had installed with no buyer on the machine. */
export type SellerList = {
  /** The id of every app with a manifest, games or not, finished or not. */
  apps: number[];
  /** The Steam library folders there were. */
  libraries: string[];
};

/** What the agent keeps about Steam between runs, in its state file under "steam". */
export type SteamState = Partial<SellerList> & {
  /** The session whose buyer was let in and whose downloads are not removed yet. */
  buyer?: string;
  /** The session a picked game was started for. */
  launched?: string;
};

/** One key of the agent's state file. */
export type Section<T> = { load(): T | undefined; save(value: T): void };

/** `key` of the JSON file at `path`; the file's other keys stay as they are. */
export function fileSection<T>(path: string, key: string): Section<T> {
  const whole = (): Record<string, unknown> => {
    try {
      const json = JSON.parse(readFileSync(path, "utf-8")) as Record<string, unknown>;
      return json !== null && typeof json === "object" && !Array.isArray(json) ? json : {};
    } catch {
      return {};
    }
  };
  return {
    load: () => whole()[key] as T | undefined,
    save(value) {
      writeFileSync(path, `${JSON.stringify({ ...whole(), [key]: value }, null, 2)}\n`, { mode: 0o600 });
    },
  };
}

/** The ids of the apps with a manifest in a library; throws when its steamapps folder cannot be read. */
function manifests(library: string): { appId: number; file: string }[] {
  return readdirSync(join(library, "steamapps")).flatMap((file) => {
    const match = APP_MANIFEST.exec(file);
    return match === null ? [] : [{ appId: Number(match[1]), file }];
  });
}

/**
 * What is installed right now, as a seller's list. Undefined when no Steam
 * library is found or one cannot be read: a list made then would leave out
 * games that are there, and those would later be removed as new.
 */
export function readSellerList(steamDirs: string[]): SellerList | undefined {
  const libraries = steamLibraries(steamDirs);
  if (libraries.length === 0) return undefined;
  const apps = new Set<number>();
  for (const library of libraries) {
    // A library Steam names but that is not there holds nothing to list.
    if (!existsSync(join(library, "steamapps"))) continue;
    try {
      for (const { appId } of manifests(library)) apps.add(appId);
    } catch {
      return undefined;
    }
  }
  return { apps: [...apps].sort((a, b) => a - b), libraries };
}

/** A folder name Steam can have given a game: one path segment, never a way out of steamapps\common. */
const FOLDER = /^[^\\/:*?"<>|]+$/;
const isFolder = (name: unknown): name is string =>
  typeof name === "string" && FOLDER.test(name) && name.trim() !== "" && !/^\.+$/.test(name.trim());

/**
 * Remove every app that is not on the seller's list from the Steam libraries:
 * its manifest, steamapps\common\<installdir> and steamapps\downloading\<appid>
 * (and what Steam keeps of a download in steamapps\temp). Nothing of an app on
 * the list is touched, nor a folder such an app shares. One line of log per
 * app removed. Resolves to how many apps could not be removed in full; their
 * manifests stay, so that a later run finds them again.
 */
export async function removeNewGames(
  steamDirs: string[],
  list: SellerList,
  log: (line: string) => void,
): Promise<number> {
  const keep = new Set(list.apps);
  const libraries = new Set([...steamLibraries(steamDirs), ...list.libraries]);
  let failed = 0;
  const gone = async (path: string): Promise<boolean> => {
    try {
      await rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      return true;
    } catch {
      return false;
    }
  };

  for (const library of libraries) {
    const apps = join(library, "steamapps");
    let found: { appId: number; file: string }[];
    try {
      found = manifests(library);
    } catch {
      continue;
    }
    const read = ({ file }: { file: string }) => {
      try {
        const state = parseVdf(readFileSync(join(apps, file), "utf-8")).appstate;
        return state !== undefined && typeof state !== "string" ? state : {};
      } catch {
        return {};
      }
    };
    // The folders of the seller's apps, which nothing below may remove.
    const kept = new Set<string>();
    for (const one of found) {
      if (!keep.has(one.appId)) continue;
      const { installdir } = read(one);
      if (typeof installdir === "string") kept.add(installdir.trim().toLowerCase());
    }

    const removed = new Set<number>();
    for (const one of found) {
      if (keep.has(one.appId)) continue;
      const { installdir, name } = read(one);
      const called = typeof name === "string" && name.trim() !== "" ? `"${name.trim().slice(0, 120)}"` : "an unnamed app";
      const paths = [join(apps, "downloading", String(one.appId)), join(apps, "temp", String(one.appId))];
      if (isFolder(installdir) && !kept.has(installdir.trim().toLowerCase())) paths.push(join(apps, "common", installdir));
      const results = [];
      for (const path of paths) results.push(await gone(path));
      // The manifest goes last: while it is there, the app is found again.
      if (results.every(Boolean) && (await gone(join(apps, one.file)))) {
        removed.add(one.appId);
        log(`Steam: removed ${called} (app ${one.appId}) from ${library}: it was not on this PC before the session`);
      } else {
        failed += 1;
        log(`Steam: ${called} (app ${one.appId}) in ${library} could not be removed in full; it is tried again`);
      }
    }

    // A download that has no manifest (yet).
    let downloads: string[] = [];
    try {
      downloads = readdirSync(join(apps, "downloading")).filter((entry) => /^\d+$/.test(entry));
    } catch {
      // No download folder: nothing was ever downloaded here.
    }
    for (const entry of downloads) {
      const appId = Number(entry);
      if (keep.has(appId) || removed.has(appId) || found.some((one) => one.appId === appId)) continue;
      if (await gone(join(apps, "downloading", entry))) {
        log(`Steam: removed the unfinished download of app ${appId} from ${library}: it was not on this PC before the session`);
      } else {
        failed += 1;
        log(`Steam: the unfinished download of app ${appId} in ${library} could not be removed; it is tried again`);
      }
    }
  }
  return failed;
}

/** The seller's list on this machine, and what follows from it. */
export class SellerGames {
  constructor(
    private readonly deps: {
      /** Where Steam may be installed. */
      steamDirs: string[];
      /** "steam" in the agent's state file. */
      store: Section<SteamState>;
      log(line: string): void;
    },
  ) {}

  private get state(): SteamState {
    const state = this.deps.store.load();
    return state !== null && typeof state === "object" ? state : {};
  }

  /** The seller's list; undefined while none was taken. */
  list(): SellerList | undefined {
    const { apps, libraries } = this.state;
    if (!Array.isArray(apps) || !Array.isArray(libraries)) return undefined;
    return {
      apps: apps.filter((app): app is number => Number.isInteger(app)),
      libraries: libraries.filter((library): library is string => typeof library === "string"),
    };
  }

  /**
   * Take what is installed now as the seller's list. Called when the agent
   * starts and whenever no session runs; does nothing while a buyer's
   * downloads may still be there, or while Steam's libraries cannot be read.
   */
  refresh(): void {
    const state = this.state;
    if (state.buyer !== undefined) return;
    this.take(state);
  }

  /** Take what is installed now as the seller's list, whatever came before: `npm start apps`. */
  record(): SellerList | undefined {
    const { launched } = this.state;
    return this.take(launched === undefined ? {} : { launched }, true);
  }

  private take(state: SteamState, always = false): SellerList | undefined {
    const now = readSellerList(this.deps.steamDirs);
    if (now === undefined) return undefined;
    const before = this.list();
    const same = before !== undefined && JSON.stringify(before) === JSON.stringify(now);
    if (!same || always) this.deps.store.save({ ...state, ...now });
    if (!same) {
      this.deps.log(
        `Steam: the seller's list is ${now.apps.length} installed app(s) in ${now.libraries.length} library folder(s); ` +
          "anything a buyer adds to it is removed when their session ends",
      );
    }
    return now;
  }

  /** A buyer is let onto the machine: from here on what is new in Steam's libraries is theirs. */
  letIn(session: string): void {
    this.refresh();
    const state = this.state;
    if (state.buyer !== session) this.deps.store.save({ ...state, buyer: session });
  }

  /**
   * Remove what buyers added, if a buyer was on the machine since the last
   * time. Never throws: what could not be removed is said in the log and
   * tried again at the next call.
   */
  async clean(): Promise<void> {
    const state = this.state;
    if (state.buyer === undefined) return;
    const list = this.list();
    let failed = 0;
    if (list !== undefined) {
      try {
        failed = await removeNewGames(this.deps.steamDirs, list, this.deps.log);
      } catch (error) {
        failed = 1;
        this.deps.log(`Steam: new games could not be removed: ${(error as Error).message}`);
      }
    }
    if (failed > 0) return;
    const { buyer: _, ...rest } = this.state;
    this.deps.store.save(rest);
  }

  /** The games a buyer may pick: installed in full, and on the seller's list. */
  games(): SteamGame[] {
    const list = this.list();
    if (list === undefined) return [];
    const keep = new Set(list.apps);
    return installedGames(this.deps.steamDirs).filter((game) => keep.has(game.appId));
  }

  /** `games`, of what a look at the machine found: nothing a buyer installed is offered to the next one. */
  offered(found: SteamGame[]): SteamGame[] {
    const list = this.list();
    if (list === undefined) return found;
    const keep = new Set(list.apps);
    return found.filter((game) => keep.has(game.appId));
  }

  /** The session a picked game was started for, if any. */
  launched(): string | undefined {
    return this.state.launched;
  }

  started(session: string): void {
    this.deps.store.save({ ...this.state, launched: session });
  }
}

/** Whether Steam's ActiveProcess\ActiveUser, as the registry prints it, names a signed-in account. */
export function activeUser(value: string | undefined): boolean {
  const id = Number((value ?? "").trim() || 0);
  return Number.isFinite(id) && id !== 0;
}

export type LauncherDeps = {
  /** The games that may be started: installed, and on the seller's list. */
  games(): SteamGame[];
  /** Whether somebody is signed in to Steam in the account that plays. */
  signedIn(): Promise<boolean>;
  /** Start a game through Steam, in the session of the account that plays. */
  launch(appId: number): Promise<void>;
  /** The session a game was last started for, kept between runs. */
  launched(): string | undefined;
  started(session: string): void;
  log(line: string): void;
};

/**
 * Starts the game a buyer picked, once they have signed in to Steam. The
 * agent calls `step` on every look at a session that has its invitation and
 * is not over, so a session that ends before the sign-in just is not stepped
 * any more. A game is started at most once per session, also across
 * restarts of the agent, and nothing here ever fails a session.
 */
export class GameLauncher {
  /** The session being looked at, and the game picked for it: undefined when the pick is ignored. */
  private pick: { session: string; appId: number; game: SteamGame | undefined; waiting: boolean } | undefined;

  constructor(private readonly deps: LauncherDeps) {}

  async step(session: string, appId: number): Promise<void> {
    const { deps } = this;
    const id = session.slice(0, 8);
    try {
      if (deps.launched() === session) return;
      if (this.pick?.session !== session || this.pick.appId !== appId) {
        const game = deps.games().find((one) => one.appId === appId);
        this.pick = { session, appId, game, waiting: false };
        if (game === undefined) {
          deps.log(`${id}: the buyer picked app ${appId}, which is not among this PC's installed games; ignored`);
        }
      }
      const { game } = this.pick;
      if (game === undefined) return;
      // A sign-in that cannot be read counts as none yet.
      if (!(await deps.signedIn().catch(() => false))) {
        if (!this.pick.waiting) deps.log(`${id}: "${game.name}" starts once the buyer has signed in to Steam`);
        this.pick.waiting = true;
        return;
      }
      // Noted before the start is asked for: one start per session, whatever comes of it.
      deps.started(session);
      await deps.launch(appId);
      deps.log(`${id}: the buyer is signed in to Steam; "${game.name}" (app ${appId}) is started for them`);
    } catch (error) {
      deps.log(`${id}: the picked game was not started: ${((error as Error).message ?? "").split(/\r?\n/)[0]!.slice(0, 160)}`);
    }
  }
}
