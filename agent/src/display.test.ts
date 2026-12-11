import { describe, expect, it } from "vitest";

import { FakeAccess } from "./access.fake.js";
import {
  chooseDisplay,
  chooseMode,
  parseAnswer,
  withDisplayMatch,
  type Display,
  type DisplaySystem,
  type Mode,
} from "./display.js";

const mode = (width: number, height: number, hz = 60): Mode => ({ width, height, hz });
const T4_MODES = [
  mode(800, 600),
  mode(1024, 768),
  mode(1280, 720),
  mode(1280, 800),
  mode(1366, 768),
  mode(1600, 900),
  mode(1680, 1050),
  mode(1920, 1080),
  mode(1920, 1200),
  mode(2560, 1440),
  mode(2560, 1600),
  mode(3840, 2160),
  mode(3840, 2160, 30),
];
const display = (over: Partial<Display> = {}): Display => ({
  device: "\\\\.\\DISPLAY1",
  card: "NVIDIA Tesla T4",
  primary: true,
  current: mode(1920, 1080),
  modes: T4_MODES,
  ...over,
});
const screen = (width: number, height: number, hz = 60) => ({ width, height, hz });

describe("the mode a display is put in for a buyer's screen", () => {
  it("is the buyer's own size when the display lists it", () => {
    expect(chooseMode(display(), screen(2560, 1440))).toMatchObject({ mode: mode(2560, 1440) });
    expect(chooseMode(display(), screen(2560, 1600))).toMatchObject({ mode: mode(2560, 1600) });
    expect(chooseMode(display(), screen(1920, 1200))).toMatchObject({ mode: mode(1920, 1200) });
  });

  it("is a listed mode of the buyer's shape when their size is not listed", () => {
    // A 2880x1800 laptop panel is 16:10.
    expect(chooseMode(display(), screen(2880, 1800))).toMatchObject({ mode: mode(2560, 1600) });
    expect(chooseMode(display(), screen(3840, 2400))).toMatchObject({ mode: mode(2560, 1600) });
  });

  it("is no larger than the lines it is streamed at need", () => {
    // A stream has 1440 lines at most: a 4K mode would only be scaled down to them.
    expect(chooseMode(display(), screen(3840, 2160))).toMatchObject({ mode: mode(2560, 1440) });
    expect(chooseMode(display(), screen(5120, 2880))).toMatchObject({ mode: mode(2560, 1440) });
    // 1366x768 and 1280x720 both stream at 720 lines; the second is not scaled.
    expect(chooseMode(display(), screen(1366, 768))).toMatchObject({ mode: mode(1280, 720) });
    expect(chooseMode(display(), screen(1536, 864))).toMatchObject({ mode: mode(1280, 720) });
  });

  it("is never larger than the buyer's screen", () => {
    expect(chooseMode(display(), screen(1600, 900))).toMatchObject({ mode: mode(1280, 720) });
    expect(chooseMode(display({ current: mode(2560, 1440) }), screen(1920, 1080))).toMatchObject({ mode: mode(1920, 1080) });
  });

  it("is the widest listed mode that fits the screen when none has its shape", () => {
    // An ultrawide: nothing listed is 21:9.
    expect(chooseMode(display(), screen(3440, 1440))).toMatchObject({ mode: mode(2560, 1440) });
    // A phone held sideways.
    expect(chooseMode(display({ current: mode(1280, 720) }), screen(2532, 1170))).toMatchObject({ mode: mode(1920, 1080) });
  });

  it("takes a screen held upright as the same screen lying down", () => {
    expect(chooseMode(display(), screen(1440, 2560))).toMatchObject({ mode: mode(2560, 1440) });
  });

  it("refreshes 60 times a second, as the stream does, or the nearest the display has", () => {
    const rates = display({
      modes: [mode(2560, 1440, 30), mode(2560, 1440, 59), mode(2560, 1440, 60), mode(2560, 1440, 120), mode(2560, 1440, 144)],
    });
    expect(chooseMode(rates, screen(2560, 1440, 144))).toMatchObject({ mode: mode(2560, 1440, 60) });
    expect(chooseMode(rates, screen(2560, 1440, 60))).toMatchObject({ mode: mode(2560, 1440, 60) });
    const odd = display({ modes: [mode(2560, 1440, 30), mode(2560, 1440, 75), mode(2560, 1440, 50)] });
    expect(chooseMode(odd, screen(2560, 1440, 144))).toMatchObject({ mode: mode(2560, 1440, 50) });
    // A 50 Hz screen gets 50 when the display has it.
    expect(chooseMode(odd, screen(2560, 1440, 50))).toMatchObject({ mode: mode(2560, 1440, 50) });
  });

  it("changes nothing when the display is in that mode already", () => {
    expect(chooseMode(display(), screen(1920, 1080))).toEqual({ keep: expect.stringMatching(/already/) });
  });

  it("changes nothing when no listed mode fits the screen", () => {
    expect(chooseMode(display({ modes: [mode(1920, 1080), mode(2560, 1440)] }), screen(1280, 720))).toEqual({
      keep: expect.stringMatching(/lists no mode/),
    });
    expect(chooseMode(display({ modes: [] }), screen(2560, 1440))).toEqual({ keep: expect.stringMatching(/lists no mode/) });
  });

  it("never goes below 600 lines, where games stop fitting", () => {
    expect(chooseMode(display(), screen(640, 360))).toEqual({ keep: expect.stringMatching(/lists no mode/) });
    expect(chooseMode(display({ modes: [mode(640, 480), mode(1920, 1080)] }), screen(1280, 720))).toEqual({
      keep: expect.stringMatching(/lists no mode/),
    });
  });

  it("says why", () => {
    expect(chooseMode(display(), screen(2560, 1440))).toMatchObject({ why: "the buyer's own size" });
    expect(chooseMode(display(), screen(2880, 1800))).toMatchObject({ why: expect.stringMatching(/shape/) });
    expect(chooseMode(display(), screen(3440, 1440))).toMatchObject({ why: expect.stringMatching(/fits/) });
  });
});

describe("the display whose mode is changed", () => {
  const basic = display({ device: "\\\\.\\DISPLAY1", card: "Microsoft Basic Display Adapter" });
  const nvidia = display({ device: "\\\\.\\DISPLAY2", card: "NVIDIA Tesla T4", primary: false });
  const radeon = display({ device: "\\\\.\\DISPLAY3", card: "AMD Radeon RX 6600", primary: false });

  it("is the one on the NVIDIA card, wherever it is listed", () => {
    expect(chooseDisplay([basic, radeon, nvidia])).toEqual({ display: nvidia });
  });

  it("is the main one when the NVIDIA card has several", () => {
    const second = display({ device: "\\\\.\\DISPLAY4", primary: true });
    expect(chooseDisplay([nvidia, second])).toEqual({ display: second });
  });

  it("is on another real card when there is no NVIDIA card", () => {
    expect(chooseDisplay([basic, radeon])).toEqual({ display: radeon });
  });

  it("is never one drawn by Windows' software renderer", () => {
    expect(chooseDisplay([basic])).toEqual({ problem: expect.stringMatching(/graphics card/) });
    expect(chooseDisplay([display({ card: "Microsoft Basic Render Driver" })])).toMatchObject({ problem: expect.any(String) });
    expect(chooseDisplay([])).toMatchObject({ problem: expect.any(String) });
  });
});

describe("what the helper in the buyer's Windows session answers", () => {
  const answer = (over: object = {}) =>
    JSON.stringify({
      id: "r1",
      ok: true,
      displays: [
        { device: "\\\\.\\DISPLAY1", card: "NVIDIA Tesla T4", primary: true, current: [1920, 1080, 60], modes: [[1920, 1080, 60], [2560, 1440, 60]] },
      ],
      ...over,
    });

  it("is read into displays and their modes", () => {
    expect(parseAnswer(answer(), "r1")).toEqual([
      { device: "\\\\.\\DISPLAY1", card: "NVIDIA Tesla T4", primary: true, current: mode(1920, 1080), modes: [mode(1920, 1080), mode(2560, 1440)] },
    ]);
  });

  it("is read with the byte-order mark Windows PowerShell may write", () => {
    expect(parseAnswer(`\uFEFF${answer()}`, "r1")).toHaveLength(1);
  });

  it("is not yet there while it answers an earlier request, or is half written", () => {
    expect(parseAnswer(answer(), "r2")).toBeUndefined();
    expect(parseAnswer(answer().slice(0, 40), "r1")).toBeUndefined();
    expect(parseAnswer("", "r1")).toBeUndefined();
  });

  it("is a failure when the helper says so, quoted briefly", () => {
    expect(() => parseAnswer(answer({ ok: false, error: "DISP_CHANGE_BADMODE" }), "r1")).toThrow(/DISP_CHANGE_BADMODE/);
    expect(() => parseAnswer(answer({ ok: false, error: "x".repeat(5000) }), "r1")).toThrow(/^.{0,300}$/s);
  });

  it("is refused when it does not name displays as Windows does", () => {
    // The folder is writable by the account buyers play in: nothing in it is trusted.
    const bad = (one: object) => () => parseAnswer(answer({ displays: [one] }), "r1");
    const good = { device: "\\\\.\\DISPLAY1", card: "NVIDIA Tesla T4", primary: true, current: [1920, 1080, 60], modes: [] };
    expect(bad({ ...good, device: "C:\\Windows\\System32" })).toThrow(/not what the helper writes/);
    expect(bad({ ...good, current: [1920, "1080", 60] })).toThrow(/not what the helper writes/);
    expect(bad({ ...good, modes: [[1920, 1080]] })).toThrow(/not what the helper writes/);
    expect(bad({ ...good, card: 7 })).toThrow(/not what the helper writes/);
    expect(() => parseAnswer(answer({ displays: "all" }), "r1")).toThrow(/not what the helper writes/);
  });
});

class FakeDisplays implements DisplaySystem {
  shown: Display[] = [display()];
  did: string[] = [];
  setFails = false;
  restoreFails = false;
  listFails = false;

  async displays() {
    if (this.listFails) throw new Error("the display helper did not answer");
    return this.shown;
  }
  async set(device: string, to: Mode) {
    if (this.setFails) throw new Error("DISP_CHANGE_BADMODE");
    this.did.push(`set ${device} ${to.width}x${to.height}@${to.hz}`);
  }
  async restore() {
    if (this.restoreFails) throw new Error("the display helper did not answer");
    this.did.push("restore");
  }
}

describe("letting a buyer in with the display matched to their screen", () => {
  const LOCK = "5b".repeat(32);
  const LOCK_2 = "6c".repeat(32);
  const world = (steamOnly = false) => {
    const access = new FakeAccess();
    const displays = new FakeDisplays();
    const log: string[] = [];
    const matched = withDisplayMatch(access, displays, { log: (line) => log.push(line), steamOnly });
    return { access, displays, log, matched };
  };

  it("asks for the buyer's screen before it lets them in", () => {
    expect(world().matched.wantsScreen).toBe(true);
  });

  it("sets the mode first, then makes the invitation", async () => {
    const { access, displays, log, matched } = world();
    const order: string[] = [];
    const set = displays.set.bind(displays);
    displays.set = async (device, to) => {
      order.push("set");
      await set(device, to);
    };
    const invite = access.invite.bind(access);
    access.invite = async (session) => {
      order.push("invite");
      return invite(session);
    };
    await matched.invite({ session: LOCK, minutes: 60, screen: screen(2560, 1440, 144) });
    expect(order).toEqual(["set", "invite"]);
    expect(displays.did).toEqual(["set \\\\.\\DISPLAY1 2560x1440@60"]);
    expect(log.join("\n")).toMatch(/DISPLAY1 \(NVIDIA Tesla T4\) put in 2560x1440 @ 60 Hz/);
    expect(log.join("\n")).toMatch(/2560x1440 @ 144 Hz/);
    expect(log.join("\n")).toMatch(/was 1920x1080 @ 60 Hz/);
  });

  it("puts the display back when the session is closed, after the stream is stopped", async () => {
    const { access, displays, matched } = world();
    await matched.invite({ session: LOCK, minutes: 60, screen: screen(2560, 1440) });
    await matched.close(LOCK);
    expect(access.asked.at(-1)).toBe("close 5b5b5b5b");
    expect(displays.did).toEqual(["set \\\\.\\DISPLAY1 2560x1440@60", "restore"]);
  });

  it("puts the display back even when stopping the stream failed, and still reports that failure", async () => {
    const { access, displays, matched } = world();
    await matched.invite({ session: LOCK, minutes: 60, screen: screen(2560, 1440) });
    access.closeFails = true;
    await expect(matched.close(LOCK)).rejects.toThrow(/no connection/);
    expect(displays.did.at(-1)).toBe("restore");
  });

  it("puts the display back for a close it did not see the invitation of, as after a restart", async () => {
    const { displays, matched } = world();
    await matched.close(LOCK);
    expect(displays.did).toEqual(["restore"]);
  });

  it("leaves a newer buyer's mode alone when an earlier session is closed late", async () => {
    const { displays, matched } = world();
    await matched.invite({ session: LOCK, minutes: 60, screen: screen(2560, 1440) });
    await matched.invite({ session: LOCK_2, minutes: 60, screen: screen(1920, 1200) });
    await matched.close(LOCK);
    expect(displays.did).toEqual(["set \\\\.\\DISPLAY1 2560x1440@60", "set \\\\.\\DISPLAY1 1920x1200@60"]);
  });

  it("lets the buyer in at the display's own mode when their screen is not known", async () => {
    const { access, displays, log, matched } = world();
    await matched.invite({ session: LOCK, minutes: 60 });
    expect(displays.did).toEqual([]);
    expect(access.live).toBeDefined();
    expect(log.join("\n")).toMatch(/screen is not known/);
  });

  it("lets the buyer in all the same when the mode cannot be set", async () => {
    for (const fail of ["setFails", "listFails"] as const) {
      const { access, displays, log, matched } = world();
      displays[fail] = true;
      await matched.invite({ session: LOCK, minutes: 60, screen: screen(2560, 1440) });
      expect(access.live).toBeDefined();
      expect(log.join("\n")).toMatch(/keeps its mode/);
    }
  });

  it("does not fail a close over a display that could not be put back", async () => {
    const { displays, log, matched } = world();
    await matched.invite({ session: LOCK, minutes: 60, screen: screen(2560, 1440) });
    displays.restoreFails = true;
    await matched.close(LOCK);
    expect(log.join("\n")).toMatch(/could not be put back/);
  });

  it("changes no display that is drawn by the software renderer", async () => {
    const { access, displays, log, matched } = world();
    displays.shown = [display({ card: "Microsoft Basic Display Adapter" })];
    await matched.invite({ session: LOCK, minutes: 60, screen: screen(2560, 1440) });
    expect(displays.did).toEqual([]);
    expect(access.live).toBeDefined();
    expect(log.join("\n")).toMatch(/graphics card/);
  });

  it("warns on a Steam-only machine whose NVIDIA display is not the main one, where Steam opens", async () => {
    const { displays, log, matched } = world(true);
    displays.shown = [display({ primary: false }), display({ device: "\\\\.\\DISPLAY2", card: "Microsoft Basic Display Adapter" })];
    await matched.invite({ session: LOCK, minutes: 60, screen: screen(2560, 1440) });
    expect(log.join("\n")).toMatch(/not Windows' main display/);
    const fine = world(true);
    await fine.matched.invite({ session: LOCK, minutes: 60, screen: screen(2560, 1440) });
    expect(fine.log.join("\n")).not.toMatch(/main display/);
  });

  it("never writes the invitation into the log", async () => {
    const { access, log, matched } = world();
    await matched.invite({ session: LOCK, minutes: 60, screen: screen(2560, 1440) });
    expect(log.join("\n")).not.toContain(access.next.pin);
    expect(log.join("\n")).not.toContain("s3cr3t");
  });
});
