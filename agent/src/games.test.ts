import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  activeUser,
  fileSection,
  GameLauncher,
  readSellerList,
  removeNewGames,
  SellerGames,
  STEAM_REDISTRIBUTABLES,
  type SteamState,
} from "./games.js";
import { fileState } from "./listing.js";

const SESSION = "5b".repeat(32);
const OTHER = "6c".repeat(32);

/** A machine's Steam in a throwaway folder: its own library and a second one on "another drive". */
let root: string;
let steam: string;
let second: string;
let stateFile: string;
let log: string[];

const manifest = (appId: number, name: string, installdir: string, flags = 4) =>
  `"AppState"\n{\n\t"appid"\t\t"${appId}"\n\t"name"\t\t"${name}"\n\t"StateFlags"\t\t"${flags}"\n\t"installdir"\t\t"${installdir}"\n}\n`;

/** Put an app in a library the way Steam does: a manifest, and its files under common. */
function install(library: string, appId: number, name: string, installdir = name, flags = 4) {
  const apps = join(library, "steamapps");
  mkdirSync(join(apps, "common", installdir), { recursive: true });
  writeFileSync(join(apps, `appmanifest_${appId}.acf`), manifest(appId, name, installdir, flags));
  writeFileSync(join(apps, "common", installdir, "game.exe"), `the files of ${name}`);
}

/** Leave what Steam keeps of a download that is under way. */
function download(library: string, appId: number) {
  mkdirSync(join(library, "steamapps", "downloading", String(appId)), { recursive: true });
  writeFileSync(join(library, "steamapps", "downloading", String(appId), "chunk"), "half a game");
}

const there = (library: string, ...path: string[]) => existsSync(join(library, "steamapps", ...path));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "kodesal-steam-"));
  steam = join(root, "Steam");
  second = join(root, "SteamLibrary");
  stateFile = join(root, ".agent-state.json");
  log = [];
  mkdirSync(join(second, "steamapps"), { recursive: true });
  mkdirSync(join(steam, "steamapps"), { recursive: true });
  writeFileSync(
    join(steam, "steamapps", "libraryfolders.vdf"),
    `"libraryfolders"\n{\n\t"0"\n\t{\n\t\t"path"\t\t${JSON.stringify(steam)}\n\t}\n\t"1"\n\t{\n\t\t"path"\t\t${JSON.stringify(second)}\n\t}\n}\n`,
  );
  // What the seller installed.
  install(steam, 730, "Counter-Strike 2", "Counter-Strike Global Offensive");
  install(steam, 228980, "Steamworks Common Redistributables", "Steamworks Shared");
  install(second, 1245620, "ELDEN RING");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

const sellerGames = () =>
  new SellerGames({ steamDirs: [steam], store: fileSection<SteamState>(stateFile, "steam"), log: (line) => log.push(line) });

describe("the seller's list", () => {
  it("is every app with a manifest in every library, games or not", () => {
    expect(readSellerList([steam])).toEqual({ apps: [730, 228980, 1245620], libraries: [steam, second] });
  });

  it("is not made of a machine where no Steam library is found", () => {
    expect(readSellerList([join(root, "nowhere")])).toBeUndefined();
    const games = new SellerGames({
      steamDirs: [join(root, "nowhere")],
      store: fileSection<SteamState>(stateFile, "steam"),
      log: (line) => log.push(line),
    });
    games.refresh();
    expect(games.list()).toBeUndefined();
    expect(games.games()).toEqual([]);
  });

  it("is kept in the agent's state file, next to which seller the agent serves", () => {
    const listing = fileState(stateFile);
    listing.save({ seller: "addr_test1seller", listingId: "pc-1" });
    sellerGames().refresh();
    expect(JSON.parse(readFileSync(stateFile, "utf-8"))).toEqual({
      seller: "addr_test1seller",
      listingId: "pc-1",
      steam: { apps: [730, 228980, 1245620], libraries: [steam, second] },
    });
    // The listing's own state is written without losing it, and does not take it for its own.
    listing.save({ seller: "addr_test1seller", listingId: "pc-2" });
    expect(sellerGames().list()?.apps).toEqual([730, 228980, 1245620]);
    expect(fileState(stateFile).load()).toEqual({ seller: "addr_test1seller", listingId: "pc-2" });
  });

  it("follows what the seller installs while no session runs", () => {
    const games = sellerGames();
    games.refresh();
    install(steam, 570, "Dota 2", "dota 2 beta");
    games.refresh();
    expect(games.list()?.apps).toEqual([570, 730, 228980, 1245620]);
    expect(games.games().map((game) => game.name)).toEqual(["Counter-Strike 2", "Dota 2", "ELDEN RING"]);
  });

  it("is not taken anew while a buyer's downloads may be there", () => {
    const games = sellerGames();
    games.refresh();
    games.letIn(SESSION);
    install(steam, 570, "Dota 2", "dota 2 beta");
    games.refresh();
    // Nor by an agent that starts in the middle of the session.
    sellerGames().refresh();
    expect(games.list()?.apps).toEqual([730, 228980, 1245620]);
    expect(games.games().map((game) => game.appId)).not.toContain(570);
    expect(games.offered([{ appId: 570, name: "Dota 2" }, { appId: 730, name: "Counter-Strike 2" }])).toEqual([
      { appId: 730, name: "Counter-Strike 2" },
    ]);
  });

  it("is empty, and recorded, on a Steam with no game at all", () => {
    for (const app of [730, 228980]) rmSync(join(steam, "steamapps", `appmanifest_${app}.acf`));
    rmSync(join(second, "steamapps", "appmanifest_1245620.acf"));
    expect(readSellerList([steam])).toEqual({ apps: [], libraries: [steam, second] });
    const games = sellerGames();
    games.refresh();
    expect(games.list()).toEqual({ apps: [], libraries: [steam, second] });
    expect(JSON.parse(readFileSync(stateFile, "utf-8")).steam).toEqual({ apps: [], libraries: [steam, second] });
    expect(log).toHaveLength(1);
    // The same list again is not news.
    sellerGames().refresh();
    expect(log).toHaveLength(1);
  });

  it("is empty on a Steam that has not even made its steamapps folder", () => {
    const bare = join(root, "BareSteam");
    mkdirSync(bare);
    expect(readSellerList([bare, join(root, "nowhere")])).toEqual({ apps: [], libraries: [bare] });
  });

  it("stays empty when a buyer installs a game on a machine that had none: the game is removed", async () => {
    const bare = join(root, "BareSteam");
    mkdirSync(bare);
    const start = () =>
      new SellerGames({ steamDirs: [bare], store: fileSection<SteamState>(stateFile, "steam"), log: (line) => log.push(line) });
    // The agent starts: 0 games.
    const games = start();
    games.refresh();
    expect(games.list()).toEqual({ apps: [], libraries: [bare] });

    games.letIn(SESSION);
    install(bare, 570, "Dota 2", "dota 2 beta");
    download(bare, 440);
    // Nothing takes the buyer's game for the seller's: not an idle look, not a restart of the agent.
    games.refresh();
    start().refresh();
    expect(games.list()?.apps).toEqual([]);
    expect(games.games()).toEqual([]);

    await games.clean();
    expect(there(bare, "appmanifest_570.acf")).toBe(false);
    expect(there(bare, "common", "dota 2 beta")).toBe(false);
    expect(there(bare, "downloading", "440")).toBe(false);
    expect(log.filter((line) => /^Steam: removed/.test(line))).toHaveLength(2);
    games.refresh();
    start().refresh();
    expect(games.list()).toEqual({ apps: [], libraries: [bare] });
    expect(games.owed()).toBe(false);
  });

  it("is kept as it is by an agent that starts with one: nothing on it is dropped", () => {
    // A list from an earlier version of the agent, with an app this look does not find.
    fileSection<SteamState>(stateFile, "steam").save({ apps: [228980, 413150], libraries: [steam] });
    const games = sellerGames();
    games.refresh();
    expect(games.list()).toEqual({ apps: [730, 228980, 413150, 1245620], libraries: [steam, second] });
    // A library that is away for a moment takes nothing off the list.
    renameSync(join(second, "steamapps"), join(second, "away"));
    sellerGames().refresh();
    expect(games.list()?.apps).toEqual([730, 228980, 413150, 1245620]);
  });

  it("is taken anew by `npm start apps`, whatever came before", () => {
    const games = sellerGames();
    games.refresh();
    games.letIn(SESSION);
    install(steam, 570, "Dota 2", "dota 2 beta");
    expect(games.record()?.apps).toEqual([570, 730, 228980, 1245620]);
    expect(games.list()?.apps).toContain(570);
  });
});

describe("removing what a buyer installed", () => {
  it("removes only the new games: manifest, folder and download", async () => {
    const games = sellerGames();
    games.refresh();
    games.letIn(SESSION);
    install(steam, 570, "Dota 2", "dota 2 beta");
    download(steam, 570);
    install(second, 1091500, "Cyberpunk 2077", "Cyberpunk 2077", 1026);
    download(second, 1091500);
    // A download that has no manifest yet.
    download(steam, 440);
    log = [];

    await games.clean();

    expect(there(steam, "appmanifest_570.acf")).toBe(false);
    expect(there(steam, "common", "dota 2 beta")).toBe(false);
    expect(there(steam, "downloading", "570")).toBe(false);
    expect(there(second, "appmanifest_1091500.acf")).toBe(false);
    expect(there(second, "common", "Cyberpunk 2077")).toBe(false);
    expect(there(second, "downloading", "1091500")).toBe(false);
    expect(there(steam, "downloading", "440")).toBe(false);
    // One line per removed game.
    expect(log.filter((line) => line.includes("removed"))).toHaveLength(3);
    expect(log.find((line) => line.includes('"Dota 2"'))).toContain("app 570");
    expect(log.find((line) => line.includes('"Cyberpunk 2077"'))).toContain("app 1091500");
    expect(log.find((line) => line.includes("app 440"))).toContain("unfinished download");
  });

  it("leaves everything on the seller's list, also while it is being updated", async () => {
    const games = sellerGames();
    games.refresh();
    games.letIn(SESSION);
    // Steam updates a seller's game during the session.
    writeFileSync(
      join(steam, "steamapps", "appmanifest_730.acf"),
      manifest(730, "Counter-Strike 2", "Counter-Strike Global Offensive", 1026),
    );
    download(steam, 730);
    install(steam, 570, "Dota 2", "dota 2 beta");

    await games.clean();

    expect(there(steam, "appmanifest_730.acf")).toBe(true);
    expect(there(steam, "common", "Counter-Strike Global Offensive", "game.exe")).toBe(true);
    expect(there(steam, "downloading", "730", "chunk")).toBe(true);
    expect(there(steam, "appmanifest_228980.acf")).toBe(true);
    expect(there(steam, "common", "Steamworks Shared", "game.exe")).toBe(true);
    expect(there(second, "appmanifest_1245620.acf")).toBe(true);
    expect(there(second, "common", "ELDEN RING", "game.exe")).toBe(true);
    expect(games.list()).toEqual({ apps: [730, 228980, 1245620], libraries: [steam, second] });
    expect(there(steam, "appmanifest_570.acf")).toBe(false);
  });

  it("never removes a folder a seller's game is in, nor one outside steamapps\\common", async () => {
    const games = sellerGames();
    games.refresh();
    games.letIn(SESSION);
    const apps = join(steam, "steamapps");
    // A new app that names a seller's game's folder as its own, in other casing.
    writeFileSync(join(apps, "appmanifest_731.acf"), manifest(731, "CS2 tools", "counter-strike global offensive"));
    // New apps whose manifests point out of the library.
    writeFileSync(join(apps, "appmanifest_9001.acf"), manifest(9001, "Up", ".."));
    writeFileSync(join(apps, "appmanifest_9002.acf"), manifest(9002, "Out", "..\\\\..\\\\Steam"));
    writeFileSync(join(apps, "appmanifest_9003.acf"), manifest(9003, "Away", "../../SteamLibrary"));
    writeFileSync(join(root, "precious.txt"), "the seller's own file");

    await games.clean();

    expect(there(steam, "appmanifest_731.acf")).toBe(false);
    expect(there(steam, "appmanifest_9001.acf")).toBe(false);
    expect(there(steam, "common", "Counter-Strike Global Offensive", "game.exe")).toBe(true);
    expect(there(steam, "common", "Steamworks Shared", "game.exe")).toBe(true);
    expect(there(second, "common", "ELDEN RING", "game.exe")).toBe(true);
    expect(existsSync(join(root, "precious.txt"))).toBe(true);
    expect(existsSync(join(steam, "steamapps", "libraryfolders.vdf"))).toBe(true);
  });

  it("removes what a buyer put in a library folder they added", async () => {
    const games = sellerGames();
    games.refresh();
    games.letIn(SESSION);
    const third = join(root, "BuyerLibrary");
    mkdirSync(join(third, "steamapps"), { recursive: true });
    install(third, 570, "Dota 2", "dota 2 beta");
    writeFileSync(
      join(steam, "steamapps", "libraryfolders.vdf"),
      `"libraryfolders" { "0" { "path" ${JSON.stringify(steam)} } "1" { "path" ${JSON.stringify(second)} } "2" { "path" ${JSON.stringify(third)} } }`,
    );
    await games.clean();
    expect(there(third, "appmanifest_570.acf")).toBe(false);
    expect(there(third, "common", "dota 2 beta")).toBe(false);
    expect(there(second, "common", "ELDEN RING", "game.exe")).toBe(true);
  });

  it("touches nothing when no buyer was let in, and nothing without a list", async () => {
    const games = sellerGames();
    games.refresh();
    // The seller installs a game while the agent is stopped; the agent starts and closes the machine.
    install(steam, 570, "Dota 2", "dota 2 beta");
    await sellerGames().clean();
    expect(there(steam, "common", "dota 2 beta", "game.exe")).toBe(true);

    rmSync(stateFile);
    const fresh = new SellerGames({
      steamDirs: [join(root, "nowhere")],
      store: fileSection<SteamState>(stateFile, "steam"),
      log: (line) => log.push(line),
    });
    // Without a list no buyer is let in.
    expect(() => fresh.letIn(SESSION)).toThrow(/no seller's list/);
    expect(fresh.owed()).toBe(false);
    // A state file from before that was so: a buyer was let in and there is no list.
    fileSection<SteamState>(stateFile, "steam").save({ buyer: SESSION });
    const old = sellerGames();
    await old.clean();
    await old.clean();
    old.refresh();
    sellerGames().refresh();
    expect(there(steam, "appmanifest_730.acf")).toBe(true);
    expect(there(steam, "appmanifest_570.acf")).toBe(true);
    // Nothing is taken for the seller's either, until the seller says what is.
    expect(old.list()).toBeUndefined();
    expect(old.owed()).toBe(true);
    expect(log.filter((line) => /npm start apps/.test(line))).toHaveLength(1);
    expect(old.record()?.apps).toEqual([570, 730, 228980, 1245620]);
    expect(old.owed()).toBe(false);
  });

  it("never removes Steam's own redistributables, which come with a buyer's game", async () => {
    rmSync(join(steam, "steamapps", "appmanifest_228980.acf"));
    const games = sellerGames();
    games.refresh();
    expect(games.list()?.apps).toEqual([730, 1245620]);
    games.letIn(SESSION);
    install(steam, 570, "Dota 2", "dota 2 beta");
    install(steam, STEAM_REDISTRIBUTABLES, "Steamworks Common Redistributables", "Steamworks Shared");
    await games.clean();
    expect(there(steam, "appmanifest_570.acf")).toBe(false);
    expect(there(steam, "appmanifest_228980.acf")).toBe(true);
    expect(there(steam, "common", "Steamworks Shared", "game.exe")).toBe(true);
    expect(games.owed()).toBe(false);
  });

  it("adds nothing to the list while a removal failed and is still to be tried again", async () => {
    const games = sellerGames();
    games.refresh();
    games.letIn(SESSION);
    install(steam, 570, "Dota 2", "dota 2 beta");
    // The game's folder cannot be removed: its files are held.
    chmodSync(join(steam, "steamapps", "common"), 0o555);
    try {
      await games.clean();
    } finally {
      chmodSync(join(steam, "steamapps", "common"), 0o755);
    }
    expect(there(steam, "appmanifest_570.acf")).toBe(true);
    expect(games.owed()).toBe(true);
    games.refresh();
    sellerGames().refresh();
    expect(games.list()?.apps).toEqual([730, 228980, 1245620]);
    // The next try removes it; only then does the list follow the machine again.
    await games.clean();
    expect(there(steam, "appmanifest_570.acf")).toBe(false);
    expect(games.owed()).toBe(false);
    games.refresh();
    expect(games.list()?.apps).toEqual([730, 228980, 1245620]);
  });

  it("is done once per buyer: the list is taken anew only after it", async () => {
    const games = sellerGames();
    games.refresh();
    games.letIn(SESSION);
    install(steam, 570, "Dota 2", "dota 2 beta");
    await games.clean();
    games.refresh();
    expect(games.list()?.apps).toEqual([730, 228980, 1245620]);
    // With the buyer gone, what appears next is the seller's again.
    install(steam, 440, "Team Fortress 2");
    await games.clean();
    games.refresh();
    expect(games.list()?.apps).toEqual([440, 730, 228980, 1245620]);
  });

  it("removes by the list it is given, whatever the libraries hold", async () => {
    install(steam, 570, "Dota 2", "dota 2 beta");
    const failed = await removeNewGames([steam], { apps: [730, 228980, 1245620], libraries: [steam, second] }, (line) => log.push(line));
    expect(failed).toBe(0);
    expect(there(steam, "appmanifest_570.acf")).toBe(false);
    expect(readSellerList([steam])?.apps).toEqual([730, 228980, 1245620]);
  });
});

describe("Steam's own word on who is signed in", () => {
  it("is an account id other than zero", () => {
    expect(activeUser("0x4a3b2c1")).toBe(true);
    expect(activeUser("77881234")).toBe(true);
    expect(activeUser("0x0")).toBe(false);
    expect(activeUser("0")).toBe(false);
    expect(activeUser("")).toBe(false);
    expect(activeUser(undefined)).toBe(false);
    expect(activeUser("not a number")).toBe(false);
  });
});

describe("starting the game a buyer picked", () => {
  let signedIn: boolean;
  let launches: number[];
  let done: string | undefined;
  const launcher = (over: Partial<ConstructorParameters<typeof GameLauncher>[0]> = {}) =>
    new GameLauncher({
      games: () => [
        { appId: 730, name: "Counter-Strike 2" },
        { appId: 1245620, name: "ELDEN RING" },
      ],
      signedIn: async () => signedIn,
      launch: async (appId) => void launches.push(appId),
      launched: () => done,
      started: (session) => void (done = session),
      log: (line) => log.push(line),
      ...over,
    });

  beforeEach(() => {
    signedIn = false;
    launches = [];
    done = undefined;
  });

  it("ignores an app that is not among the installed games", async () => {
    signedIn = true;
    const games = launcher();
    await games.step(SESSION, 570);
    await games.step(SESSION, 570);
    expect(launches).toEqual([]);
    expect(done).toBeUndefined();
    expect(log.filter((line) => line.includes("ignored"))).toHaveLength(1);
  });

  it("waits for the buyer's Steam sign-in", async () => {
    const games = launcher();
    await games.step(SESSION, 730);
    await games.step(SESSION, 730);
    expect(launches).toEqual([]);
    expect(log.filter((line) => line.includes("once the buyer has signed in"))).toHaveLength(1);
    signedIn = true;
    await games.step(SESSION, 730);
    expect(launches).toEqual([730]);
  });

  it("starts a game once per session, also after a restart of the agent", async () => {
    signedIn = true;
    const games = launcher();
    await games.step(SESSION, 730);
    await games.step(SESSION, 730);
    await games.step(SESSION, 1245620);
    await launcher().step(SESSION, 730);
    expect(launches).toEqual([730]);
    await games.step(OTHER, 1245620);
    expect(launches).toEqual([730, 1245620]);
  });

  it("does not try again when the start fails, and never throws", async () => {
    signedIn = true;
    const games = launcher({ launch: async () => Promise.reject(new Error("the task could not be started")) });
    await games.step(SESSION, 730);
    await games.step(SESSION, 730);
    expect(log.filter((line) => line.includes("was not started"))).toHaveLength(1);
    expect(done).toBe(SESSION);
  });

  it("takes a sign-in that cannot be read for none yet", async () => {
    let fails = true;
    const games = launcher({ signedIn: async () => (fails ? Promise.reject(new Error("reg.exe")) : true) });
    await games.step(SESSION, 730);
    expect(launches).toEqual([]);
    fails = false;
    await games.step(SESSION, 730);
    expect(launches).toEqual([730]);
  });
});
