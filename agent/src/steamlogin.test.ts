import { describe, expect, it } from "vitest";

import type { BuyerAccess } from "./access.js";
import { FakeAccess } from "./access.fake.js";
import { removeVdfBlock, SteamSignOut, withSteamSignOut, type SteamSystem } from "./steamlogin.js";

const STEAM = "C:\\Program Files (x86)\\Steam";
const PROFILE = "C:\\Users\\player";
const SID = "S-1-5-21-1-2-3-1001";

const CONFIG = `"InstallConfigStore"
{
	"Software"
	{
		"Valve"
		{
			"Steam"
			{
				"AutoUpdateWindowEnabled"		"0"
				"Accounts"
				{
					"earlier_buyer"
					{
						"SteamID"		"76561190000000001"
					}
				}
				"ConnectCache"
				{
					"4f2a91c01"		"02000000a1b2c3{not a brace}"
				}
				"CellIDServerOverride"		"0"
			}
		}
	}
	"Music"
	{
		"MusicVolume"		"80"
	}
}
`;

class FakeSystem implements SteamSystem {
  files = new Map<string, string>([
    [`${STEAM}\\config\\config.vdf`, CONFIG],
    [`${STEAM}\\config\\loginusers.vdf`, `"users" { "76561190000000001" { "AccountName" "earlier_buyer" "RememberPassword" "1" } }`],
    [`${PROFILE}\\AppData\\Local\\Steam\\local.vdf`, `"MachineUserConfigStore" { "ConnectCache" { "4f2a91c01" "tokens" } }`],
    [`${PROFILE}\\AppData\\Local\\Steam\\htmlcache\\Cookies`, "store session"],
    [`${STEAM}\\steamapps\\appmanifest_730.acf`, `"AppState" { "appid" "730" }`],
  ]);
  registry = new Map<string, string>([
    [`HKU\\${SID}\\Software\\Valve\\Steam\\AutoLoginUser`, "earlier_buyer"],
    [`HKU\\${SID}\\Software\\Valve\\Steam\\RememberPassword`, "1"],
  ]);
  steamRunning = true;
  log: string[] = [];
  failing = new Set<string>();

  private step(name: string) {
    this.log.push(name);
    if (this.failing.has(name)) throw new Error(`${name} failed`);
  }
  async stopSteam() {
    this.step("stop");
    this.steamRunning = false;
  }
  async read(path: string) {
    return this.files.get(path);
  }
  async write(path: string, text: string) {
    this.step(`write ${path}`);
    this.files.set(path, text);
  }
  async remove(path: string) {
    this.step(`remove ${path}`);
    for (const file of [...this.files.keys()]) {
      if (file === path || file.startsWith(`${path}\\`)) this.files.delete(file);
    }
  }
  async setRegistry(key: string, name: string, value: string | number) {
    this.step(`registry ${name}`);
    this.registry.set(`${key}\\${name}`, String(value));
  }
}

const signOut = (system: SteamSystem) => new SteamSignOut(system, { steamDir: STEAM, profileDir: PROFILE, userSid: SID });

describe("removing a block from a Steam settings file", () => {
  it("takes the block and everything in it, and leaves the rest as it was", () => {
    const without = removeVdfBlock(removeVdfBlock(CONFIG, "ConnectCache"), "Accounts");
    expect(without).not.toMatch(/ConnectCache|4f2a91c01|Accounts|earlier_buyer/);
    expect(without).toContain(`"AutoUpdateWindowEnabled"		"0"`);
    expect(without).toContain(`"CellIDServerOverride"		"0"`);
    expect(without).toContain(`"MusicVolume"		"80"`);
    // Still one well-formed tree.
    expect(without.split("{").length).toBe(without.split("}").length);
  });

  it("is not fooled by braces or escaped quotes inside a value", () => {
    const text = `"a" { "Keep" "1" "Gone" { "x" "}}} \\" {" "y" { "z" "1" } } "Also" "2" }`;
    expect(removeVdfBlock(text, "Gone").replace(/\s+/g, " ")).toBe(`"a" { "Keep" "1" "Also" "2" }`);
  });

  it("matches the key whatever its case, but not a value of that name", () => {
    expect(removeVdfBlock(`"a" { "connectcache" { "t" "1" } "Name" "ConnectCache" }`, "ConnectCache").replace(/\s+/g, " ")).toBe(
      `"a" { "Name" "ConnectCache" }`,
    );
  });

  it("leaves a file without the block untouched", () => {
    expect(removeVdfBlock(`"a" { "b" "1" }`, "ConnectCache")).toBe(`"a" { "b" "1" }`);
  });
});

describe("signing the buyer out of Steam", () => {
  it("closes Steam first, then removes every remembered login", async () => {
    const system = new FakeSystem();
    await signOut(system).run();

    expect(system.log[0]).toBe("stop");
    expect(system.steamRunning).toBe(false);
    expect(system.files.has(`${STEAM}\\config\\loginusers.vdf`)).toBe(false);
    expect(system.files.has(`${PROFILE}\\AppData\\Local\\Steam\\local.vdf`)).toBe(false);
    expect(system.files.has(`${PROFILE}\\AppData\\Local\\Steam\\htmlcache\\Cookies`)).toBe(false);
    const config = system.files.get(`${STEAM}\\config\\config.vdf`)!;
    expect(config).not.toMatch(/ConnectCache|Accounts|earlier_buyer|4f2a91c01/);
    expect(config).toContain("MusicVolume");
    expect(system.registry.get(`HKU\\${SID}\\Software\\Valve\\Steam\\AutoLoginUser`)).toBe("");
    expect(system.registry.get(`HKU\\${SID}\\Software\\Valve\\Steam\\RememberPassword`)).toBe("0");
  });

  it("removes the logins before the slow parts, and closes Steam once more at the end", async () => {
    // On a Steam-only machine the account's shell starts Steam again three
    // seconds after it is closed. Whatever a Steam that came up meanwhile
    // read, the one buyers meet started after everything was gone.
    const system = new FakeSystem();
    await signOut(system).run();
    const at = (step: string) => system.log.findIndex((line) => line.startsWith(step));
    const cookies = at(`remove ${PROFILE}\\AppData\\Local\\Steam\\htmlcache`);
    for (const quick of ["registry AutoLoginUser", "registry RememberPassword", `remove ${STEAM}\\config\\loginusers.vdf`, `remove ${PROFILE}\\AppData\\Local\\Steam\\local.vdf`]) {
      expect(at(quick)).toBeGreaterThan(0);
      expect(at(quick)).toBeLessThan(cookies);
    }
    expect(system.log.at(-1)).toBe("stop");
    expect(system.log.filter((line) => line === "stop")).toHaveLength(2);
  });

  it("fails when Steam could not be closed again at the end", async () => {
    const system = new FakeSystem();
    let stops = 0;
    const stop = system.stopSteam.bind(system);
    system.stopSteam = async () => {
      if (++stops === 2) throw new Error("taskkill answered 5");
      await stop();
    };
    await expect(signOut(system).run()).rejects.toThrow(/Steam sign-out.*taskkill answered 5/);
  });

  it("leaves the installed games alone", async () => {
    const system = new FakeSystem();
    await signOut(system).run();
    expect(system.files.has(`${STEAM}\\steamapps\\appmanifest_730.acf`)).toBe(true);
  });

  it("does every other step when one fails, and says which failed", async () => {
    const system = new FakeSystem();
    system.failing.add(`remove ${STEAM}\\config\\loginusers.vdf`);

    await expect(signOut(system).run()).rejects.toThrow(/Steam sign-out.*loginusers\.vdf failed/);
    expect(system.files.has(`${PROFILE}\\AppData\\Local\\Steam\\local.vdf`)).toBe(false);
    expect(system.registry.get(`HKU\\${SID}\\Software\\Valve\\Steam\\AutoLoginUser`)).toBe("");
  });

  it("removes nothing while Steam could not be closed: it would write its logins back", async () => {
    const system = new FakeSystem();
    system.failing.add("stop");

    await expect(signOut(system).run()).rejects.toThrow(/stop failed/);
    expect(system.log).toEqual(["stop"]);
    expect(system.files.has(`${STEAM}\\config\\loginusers.vdf`)).toBe(true);
  });

  it("is fine on a machine where Steam never ran", async () => {
    const system = new FakeSystem();
    system.files.clear();
    await signOut(system).run();
    expect(system.log.filter((line) => line.startsWith("write"))).toEqual([]);
  });
});

describe("a session's end on a Steam-only machine", () => {
  const LOCK = "5b".repeat(32);
  const LOCK_2 = "6c".repeat(32);
  const setup = () => {
    const system = new FakeSystem();
    const inner = new FakeAccess();
    const access: BuyerAccess = withSteamSignOut(inner, signOut(system));
    return { system, inner, access };
  };

  it("signs the buyer out after the stream is closed", async () => {
    const { system, inner, access } = setup();
    await access.invite({ session: LOCK, minutes: 30 });
    await access.close(LOCK);

    expect(inner.asked.at(-1)).toBe(`close ${LOCK.slice(0, 8)}`);
    expect(system.steamRunning).toBe(false);
    expect(system.files.has(`${STEAM}\\config\\loginusers.vdf`)).toBe(false);
  });

  it("is not over while the sign-out has not worked, so that no next buyer is let in", async () => {
    const { system, access } = setup();
    await access.invite({ session: LOCK, minutes: 30 });
    system.failing.add("stop");
    await expect(access.close(LOCK)).rejects.toThrow(/Steam sign-out/);

    system.failing.clear();
    await access.close(LOCK);
    expect(system.files.has(`${STEAM}\\config\\loginusers.vdf`)).toBe(false);
  });

  it("signs the buyer out even when the stream could not be closed", async () => {
    const { system, inner, access } = setup();
    await access.invite({ session: LOCK, minutes: 30 });
    inner.closeFails = true;

    await expect(access.close(LOCK)).rejects.toThrow(/no connection/);
    expect(system.files.has(`${STEAM}\\config\\loginusers.vdf`)).toBe(false);
  });

  it("leaves a newer buyer's Steam alone when an earlier session is closed late", async () => {
    const { system, access } = setup();
    await access.invite({ session: LOCK, minutes: 30 });
    await access.invite({ session: LOCK_2, minutes: 30 });
    await access.close(LOCK);

    expect(system.log).toEqual([]);
    expect(system.steamRunning).toBe(true);
  });

  it("signs out a session let in before a restart", async () => {
    const { system, access } = setup();
    await access.close(LOCK);
    expect(system.steamRunning).toBe(false);
  });
});
