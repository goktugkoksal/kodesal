import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { installedGame, installedGames, libraryPaths, parseVdf, usualSteamDirs } from "./steam.js";

// As Steam writes them (2024 client), shortened.
const LIBRARYFOLDERS = `"libraryfolders"
{
	"0"
	{
		"path"		"C:\\\\Program Files (x86)\\\\Steam"
		"label"		""
		"contentid"		"5923499823751384590"
		"apps"
		{
			"228980"		"481232717"
			"730"		"36591221373"
		}
	}
	"1"
	{
		"path"		"D:\\\\SteamLibrary"
		"apps"
		{
			"252950"		"25872433152"
		}
	}
}
`;
const manifest = (appId: number, name: string, flags = 4) => `"AppState"
{
	"appid"		"${appId}"
	"Universe"		"1"
	"name"		"${name}"
	"StateFlags"		"${flags}"
	"installdir"		"x"
	"InstalledDepots"
	{
		"731"
		{
			"manifest"		"1"
		}
	}
}
`;

describe("Valve's KeyValues text", () => {
  it("is read into nested objects, with escapes undone and keys in lower case", () => {
    expect(parseVdf(LIBRARYFOLDERS)).toMatchObject({
      libraryfolders: {
        "0": { path: "C:\\Program Files (x86)\\Steam", apps: { "730": "36591221373" } },
        "1": { path: "D:\\SteamLibrary" },
      },
    });
  });

  it("takes comments, unquoted words and a brace inside a string", () => {
    expect(parseVdf('// a comment\nAppState { name "Half {Life}" // more\n appid 70 }')).toEqual({
      appstate: { name: "Half {Life}", appid: "70" },
    });
  });

  it("gives what it could read of a file that ends early", () => {
    expect(parseVdf('"AppState" { "appid" "730" "name" "Counter')).toEqual({ appstate: { appid: "730", name: "Counter" } });
    expect(parseVdf("")).toEqual({});
  });
});

describe("Steam's library folders", () => {
  it("are the paths the file names", () => {
    expect(libraryPaths(LIBRARYFOLDERS)).toEqual(["C:\\Program Files (x86)\\Steam", "D:\\SteamLibrary"]);
  });

  it("are read from the older format too", () => {
    expect(libraryPaths('"LibraryFolders"\n{\n\t"TimeNextStatsReport"\t"1"\n\t"1"\t"E:\\\\Games"\n}')).toEqual(["E:\\Games"]);
  });

  it("are none in a file that is something else", () => {
    expect(libraryPaths("not a vdf")).toEqual([]);
  });
});

describe("an app manifest", () => {
  it("names an installed game and its app id", () => {
    expect(installedGame(manifest(730, "Counter-Strike 2"))).toEqual({ appId: 730, name: "Counter-Strike 2" });
    expect(installedGame(manifest(730, "Counter-Strike 2", 6))).toEqual({ appId: 730, name: "Counter-Strike 2" });
  });

  it("is no game while it is still downloading", () => {
    expect(installedGame(manifest(730, "Counter-Strike 2", 1026))).toBeUndefined();
  });

  it.each(["Steamworks Common Redistributables", "Proton 9.0 (Beta)", "Steam Linux Runtime 3.0 (sniper)", "SteamVR"])(
    "is no game when it is %s",
    (name) => {
      expect(installedGame(manifest(228980, name))).toBeUndefined();
    },
  );

  it("is no game without a name or an app id", () => {
    expect(installedGame(manifest(730, ""))).toBeUndefined();
    expect(installedGame('"AppState" { "name" "Thing" "StateFlags" "4" }')).toBeUndefined();
    expect(installedGame("garbage")).toBeUndefined();
  });
});

describe("the installed games", () => {
  let root: string | undefined;
  afterEach(() => root && rmSync(root, { recursive: true, force: true }));

  it("are those of every library, by name, each once", () => {
    root = mkdtempSync(join(tmpdir(), "steam-"));
    const main = join(root, "Steam");
    const second = join(root, "Library two");
    mkdirSync(join(main, "steamapps"), { recursive: true });
    mkdirSync(join(second, "steamapps"), { recursive: true });
    const escaped = (path: string) => path.replaceAll("\\", "\\\\");
    writeFileSync(
      join(main, "steamapps", "libraryfolders.vdf"),
      `"libraryfolders" { "0" { "path" "${escaped(main)}" } "1" { "path" "${escaped(second)}" } "2" { "path" "${escaped(join(root, "unplugged"))}" } }`,
    );
    writeFileSync(join(main, "steamapps", "appmanifest_730.acf"), manifest(730, "Counter-Strike 2"));
    writeFileSync(join(main, "steamapps", "appmanifest_228980.acf"), manifest(228980, "Steamworks Common Redistributables"));
    writeFileSync(join(main, "steamapps", "appmanifest_1.acf"), "\0\0 not text");
    writeFileSync(join(second, "steamapps", "appmanifest_252950.acf"), manifest(252950, "Rocket League"));
    writeFileSync(join(second, "steamapps", "appmanifest_1091500.acf"), manifest(1091500, "Cyberpunk 2077", 1026));
    writeFileSync(join(second, "steamapps", "notes.txt"), manifest(9, "Not a manifest"));

    expect(installedGames([main, join(root, "no steam here")])).toEqual([
      { appId: 730, name: "Counter-Strike 2" },
      { appId: 252950, name: "Rocket League" },
    ]);
  });

  it("are none on a machine without Steam", () => {
    expect(installedGames(["/nowhere/Steam"])).toEqual([]);
  });

  it("are looked for where Steam usually is", () => {
    expect(usualSteamDirs("win32", "C:\\Users\\x")[0]).toBe("C:\\Program Files (x86)\\Steam");
    expect(usualSteamDirs("darwin", "/Users/x")).toEqual(["/Users/x/Library/Application Support/Steam"]);
    expect(usualSteamDirs("linux", "/home/x")).toContain("/home/x/.local/share/Steam");
  });
});
