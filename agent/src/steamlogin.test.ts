import { describe, expect, it } from "vitest";

import type { BuyerAccess } from "./access.js";
import { FakeAccess } from "./access.fake.js";
import { hasAccounts, killed, removeVdfBlock, SteamSignOut, withSteamSignOut, type SteamSystem } from "./steamlogin.js";

const STEAM = "C:\\Program Files (x86)\\Steam";
const PROFILE = "C:\\Users\\player";
const SID = "S-1-5-21-1-2-3-1001";
const PAUSE = "C:\\ProgramData\\kodesal-steam\\pause";
const KEY = `HKU\\${SID}\\Software\\Valve\\Steam`;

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
  /** Whether steam.exe is running. */
  running = true;
  /** Whether Steam closes by itself once the pause file is there, as the account's shell has it do. */
  obeysPause = true;
  /** How a kill goes: it works, it reports "not found" although Steam is gone, or it leaves Steam running. */
  kill: "works" | "errors-but-gone" | "fails" = "works";
  /** Milliseconds waited so far. */
  waited = 0;
  log: string[] = [];
  failing = new Set<string>();

  private step(name: string) {
    this.log.push(name);
    if (this.failing.has(name)) throw new Error(`${name} failed`);
  }
  async steamRunning() {
    return this.running;
  }
  async killSteam() {
    this.step("kill");
    if (this.kill === "fails") throw new Error("taskkill answered 1");
    this.running = false;
    if (this.kill === "errors-but-gone") throw new Error("taskkill answered 255");
  }
  async sleep(ms: number) {
    this.waited += ms;
    if (this.obeysPause && this.files.has(PAUSE)) this.running = false;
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
  async readRegistry(key: string, name: string) {
    return this.registry.get(`${key}\\${name}`);
  }
  async setRegistry(key: string, name: string, value: string | number) {
    this.step(`registry ${name}`);
    this.registry.set(`${key}\\${name}`, String(value));
  }
}

/** A machine nobody is signed in to Steam on: Steam shows its sign-in screen. */
function nobodySignedIn(): FakeSystem {
  const system = new FakeSystem();
  system.files.set(`${STEAM}\\config\\loginusers.vdf`, `"users"\n{\n}\n`);
  system.registry.set(`${KEY}\\AutoLoginUser`, "");
  system.registry.set(`${KEY}\\RememberPassword`, "0");
  return system;
}

const signOut = (system: SteamSystem) =>
  new SteamSignOut(system, { steamDir: STEAM, profileDir: PROFILE, userSid: SID, pauseFile: PAUSE });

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

describe("whether Steam remembers an account", () => {
  it("does when its list of users has one", () => {
    expect(hasAccounts(`"users" { "76561190000000001" { "AccountName" "earlier_buyer" } }`)).toBe(true);
  });

  it("does not with an empty list, or with no list at all", () => {
    expect(hasAccounts(`"users"\n{\n}\n`)).toBe(false);
    expect(hasAccounts("")).toBe(false);
    expect(hasAccounts(undefined)).toBe(false);
  });
});

describe("what a taskkill of steam.exe answered", () => {
  it("counts as done when Steam was closed", () => {
    expect(killed(0, 'SUCCESS: The process "steam.exe" with PID 4242 has been terminated.')).toBe(true);
  });

  it("counts as done when there was nothing to close", () => {
    expect(killed(128, 'ERROR: The process "steam.exe" not found.')).toBe(true);
    expect(killed(255, "ERROR: The process with PID 4242 could not be terminated.\r\nReason: There is no running instance of the task.")).toBe(true);
  });

  it("does not when Windows would not close it", () => {
    expect(killed(1, "ERROR: Access is denied.")).toBe(false);
    expect(killed(255, "Reason: The operation attempted is not supported.")).toBe(false);
  });
});

describe("signing the buyer out of Steam", () => {
  it("does nothing at all when nobody is signed in", async () => {
    const system = nobodySignedIn();
    await signOut(system).run();

    expect(system.log).toEqual([]);
    expect(system.running).toBe(true);
    expect(system.waited).toBe(0);
  });

  it("does nothing on a machine where Steam never ran", async () => {
    const system = new FakeSystem();
    system.files.clear();
    system.registry.clear();
    await signOut(system).run();
    expect(system.log).toEqual([]);
  });

  it.each([
    ["an account in Steam's list", (system: FakeSystem) => system.files.set(`${STEAM}\\config\\loginusers.vdf`, `"users" { "7656" { "AccountName" "b" } }`)],
    ["an account Steam signs in by itself", (system: FakeSystem) => system.registry.set(`${KEY}\\AutoLoginUser`, "earlier_buyer")],
    ["a remembered password", (system: FakeSystem) => system.registry.set(`${KEY}\\RememberPassword`, "0x1")],
  ])("signs out when there is %s", async (_what, leave) => {
    const system = nobodySignedIn();
    leave(system);
    await signOut(system).run();

    expect(system.running).toBe(false);
    expect(await signOut(system).signedIn()).toBe(false);
  });

  it("holds Steam's restart, lets Steam close by itself, then removes every remembered login", async () => {
    const system = new FakeSystem();
    await signOut(system).run();

    expect(system.log[0]).toBe(`write ${PAUSE}`);
    expect(system.log).not.toContain("kill");
    expect(system.files.has(`${STEAM}\\config\\loginusers.vdf`)).toBe(false);
    expect(system.files.has(`${PROFILE}\\AppData\\Local\\Steam\\local.vdf`)).toBe(false);
    expect(system.files.has(`${PROFILE}\\AppData\\Local\\Steam\\htmlcache\\Cookies`)).toBe(false);
    const config = system.files.get(`${STEAM}\\config\\config.vdf`)!;
    expect(config).not.toMatch(/ConnectCache|Accounts|earlier_buyer|4f2a91c01/);
    expect(config).toContain("MusicVolume");
    expect(system.registry.get(`${KEY}\\AutoLoginUser`)).toBe("");
    expect(system.registry.get(`${KEY}\\RememberPassword`)).toBe("0");
    // Last of all Steam may start again, at its sign-in screen.
    expect(system.log.at(-1)).toBe(`remove ${PAUSE}`);
    expect(system.files.has(PAUSE)).toBe(false);
  });

  it("closes a Steam that does not close by itself, after fifteen seconds", async () => {
    const system = new FakeSystem();
    system.obeysPause = false;
    await signOut(system).run();

    expect(system.log.filter((line) => line === "kill")).toHaveLength(1);
    expect(system.waited).toBeGreaterThanOrEqual(15_000);
    expect(system.waited).toBeLessThan(17_000);
    expect(system.files.has(`${STEAM}\\config\\loginusers.vdf`)).toBe(false);
  });

  it("goes on when the kill reports a failure but Steam is gone", async () => {
    const system = new FakeSystem();
    system.obeysPause = false;
    system.kill = "errors-but-gone";
    await signOut(system).run();

    expect(system.files.has(`${STEAM}\\config\\loginusers.vdf`)).toBe(false);
    expect(system.files.has(PAUSE)).toBe(false);
  });

  it("removes nothing while Steam still runs: it would write its logins back", async () => {
    const system = new FakeSystem();
    system.obeysPause = false;
    system.kill = "fails";

    await expect(signOut(system).run()).rejects.toThrow(/^Steam sign-out: Steam is still running$/);
    expect(system.files.has(`${STEAM}\\config\\loginusers.vdf`)).toBe(true);
    expect(system.registry.get(`${KEY}\\AutoLoginUser`)).toBe("earlier_buyer");
    // Steam is not held closed for good.
    expect(system.files.has(PAUSE)).toBe(false);
  });

  it("signs out all the same when the restart could not be held", async () => {
    const system = new FakeSystem();
    system.failing.add(`write ${PAUSE}`);
    system.obeysPause = false;
    await signOut(system).run();
    expect(system.files.has(`${STEAM}\\config\\loginusers.vdf`)).toBe(false);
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
    expect(system.registry.get(`${KEY}\\AutoLoginUser`)).toBe("");
    expect(system.files.has(PAUSE)).toBe(false);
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
    expect(system.running).toBe(false);
    expect(system.files.has(`${STEAM}\\config\\loginusers.vdf`)).toBe(false);
  });

  it("is not over while the sign-out has not worked, so that no next buyer is let in", async () => {
    const { system, access } = setup();
    await access.invite({ session: LOCK, minutes: 30 });
    system.obeysPause = false;
    system.kill = "fails";
    await expect(access.close(LOCK)).rejects.toThrow(/Steam sign-out/);

    system.kill = "works";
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
    expect(system.running).toBe(true);
  });

  it("signs out a session let in before a restart", async () => {
    const { system, access } = setup();
    await access.close(LOCK);
    expect(system.running).toBe(false);
  });

  describe("with games the buyer may have installed", () => {
    const withGames = (system = new FakeSystem()) => {
      const inner = new FakeAccess();
      const done: string[] = [];
      const games = {
        letIn: (session: string) => void done.push(`let in ${session.slice(0, 8)}`),
        // What the machine is like at the moment new games are removed.
        clean: async () =>
          void done.push(
            `clean, Steam ${system.running ? "running" : "closed"}, ` +
              `${system.files.has(`${STEAM}\\config\\loginusers.vdf`) && system.registry.get(`${KEY}\\AutoLoginUser`) !== "" ? "signed in" : "signed out"}, ` +
              `${system.files.has(PAUSE) ? "held closed" : "free to start"}`,
          ),
      };
      return { system, inner, done, access: withSteamSignOut(inner, signOut(system), games) };
    };

    it("removes them after the sign-out, while Steam is still held closed", async () => {
      const { done, access, system } = withGames();
      await access.invite({ session: LOCK, minutes: 30 });
      await access.close(LOCK);
      expect(done).toEqual(["let in 5b5b5b5b", "clean, Steam closed, signed out, held closed"]);
      expect(system.files.has(PAUSE)).toBe(false);
    });

    it("removes them when the buyer signed out by themselves", async () => {
      const { done, access, system } = withGames(nobodySignedIn());
      await access.invite({ session: LOCK, minutes: 30 });
      await access.close(LOCK);
      expect(done.at(-1)).toMatch(/^clean, /);
      expect(system.log).toEqual([]);
    });

    it("removes nothing while the buyer is not signed out", async () => {
      const { done, access, system } = withGames();
      await access.invite({ session: LOCK, minutes: 30 });
      system.obeysPause = false;
      system.kill = "fails";
      await expect(access.close(LOCK)).rejects.toThrow(/Steam sign-out/);
      expect(done).toEqual(["let in 5b5b5b5b"]);
    });

    it("removes nothing of a newer buyer when an earlier session is closed late", async () => {
      const { done, access } = withGames();
      await access.invite({ session: LOCK, minutes: 30 });
      await access.invite({ session: LOCK_2, minutes: 30 });
      await access.close(LOCK);
      expect(done).toEqual(["let in 5b5b5b5b", "let in 6c6c6c6c"]);
    });
  });
});

describe("who is signed in to Steam right now", () => {
  const ACTIVE = `${KEY}\\ActiveProcess\\ActiveUser`;

  it("is what Steam says in the registry of the account that plays", async () => {
    const system = new FakeSystem();
    expect(await signOut(system).activeUser()).toBe(false);
    system.registry.set(ACTIVE, "0x0");
    expect(await signOut(system).activeUser()).toBe(false);
    system.registry.set(ACTIVE, "0x4a3b2c1");
    expect(await signOut(system).activeUser()).toBe(true);
  });

  it("is nobody after a sign-out, also when Steam was killed with somebody signed in", async () => {
    const system = new FakeSystem();
    system.registry.set(ACTIVE, "0x4a3b2c1");
    system.obeysPause = false;
    await signOut(system).run();
    expect(await signOut(system).activeUser()).toBe(false);
  });
});
