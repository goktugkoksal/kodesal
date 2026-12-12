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
/** A buyer's screen: its size in CSS pixels, its refresh rate, and its pixel ratio in percent. */
const screen = (width: number, height: number, hz = 60, scale = 100) => ({ width, height, hz, scale });
const other = (over: Partial<Display> = {}) => display({ current: mode(1024, 768), ...over });

describe("the mode a display is put in for a buyer's screen", () => {
  it("is 1920x1200 at 60 Hz for a Retina MacBook that says 1470x956, twice as sharp", () => {
    // 2940x1912 device pixels is macOS's scaled drawing size, not the panel:
    // the display is not sized by it, and a 16:10 screen gets no 16:9 mode.
    expect(chooseMode(display(), screen(1470, 956, 60, 200))).toMatchObject({ mode: mode(1920, 1200, 60) });
  });

  it("is 1920x1080 for a PC screen of 1920x1080", () => {
    expect(chooseMode(display({ current: mode(2560, 1440) }), screen(1920, 1080))).toMatchObject({ mode: mode(1920, 1080) });
  });

  it("is the buyer's own size when the display lists it", () => {
    expect(chooseMode(display(), screen(1366, 768))).toMatchObject({ mode: mode(1366, 768) });
    expect(chooseMode(display(), screen(1920, 1200))).toMatchObject({ mode: mode(1920, 1200) });
    expect(chooseMode(display(), screen(1680, 1050))).toMatchObject({ mode: mode(1680, 1050) });
    expect(chooseMode(display(), screen(1280, 720))).toMatchObject({ mode: mode(1280, 720) });
  });

  it("has the shape nearest to the buyer's screen", () => {
    expect(chooseMode(display(), screen(1440, 900, 60, 200))).toMatchObject({ mode: mode(1920, 1200) });
    expect(chooseMode(display(), screen(1280, 800))).toMatchObject({ mode: mode(1280, 800) });
    // An ultrawide screen: nothing listed has its shape, 16:9 is nearest.
    expect(chooseMode(other(), screen(3440, 1440))).toMatchObject({ mode: mode(1920, 1080) });
  });

  it("is the smallest of that shape that covers the screen when its own size is not listed", () => {
    expect(chooseMode(display(), screen(1536, 864))).toMatchObject({ mode: mode(1600, 900) });
  });

  it("is as sharp as a screen with more pixels than its size says can show", () => {
    // 1280x720 at 150% is a 1920x1080 panel.
    expect(chooseMode(other(), screen(1280, 720, 60, 150))).toMatchObject({ mode: mode(1920, 1080) });
    expect(chooseMode(other(), screen(1280, 720, 60, 100))).toMatchObject({ mode: mode(1280, 720) });
  });

  it("has no more than 1200 lines unless told otherwise", () => {
    expect(chooseMode(other(), screen(2560, 1440))).toMatchObject({ mode: mode(1920, 1080) });
    expect(chooseMode(other(), screen(3840, 2160))).toMatchObject({ mode: mode(1920, 1080) });
    expect(chooseMode(other(), screen(2560, 1600))).toMatchObject({ mode: mode(1920, 1200) });
    expect(chooseMode(other(), screen(2560, 1440), 1440)).toMatchObject({ mode: mode(2560, 1440) });
    expect(chooseMode(other(), screen(1920, 1080), 720)).toMatchObject({ mode: mode(1280, 720) });
  });

  it("is the largest of that shape when none covers the screen", () => {
    expect(chooseMode(other({ modes: [mode(1024, 768), mode(1280, 720), mode(1366, 768)] }), screen(1920, 1080))).toMatchObject({
      mode: mode(1366, 768),
    });
  });

  it("takes a screen held upright as the same screen lying down", () => {
    expect(chooseMode(display(), screen(956, 1470, 60, 200))).toMatchObject({ mode: mode(1920, 1200) });
  });

  it("refreshes 60 times a second, as the stream does, or the nearest the display has", () => {
    const rates = other({
      modes: [mode(1920, 1080, 30), mode(1920, 1080, 59), mode(1920, 1080, 60), mode(1920, 1080, 120), mode(1920, 1080, 144)],
    });
    expect(chooseMode(rates, screen(1920, 1080, 144))).toMatchObject({ mode: mode(1920, 1080, 60) });
    expect(chooseMode(rates, screen(1920, 1080, 60))).toMatchObject({ mode: mode(1920, 1080, 60) });
    const odd = other({ modes: [mode(1920, 1080, 30), mode(1920, 1080, 75), mode(1920, 1080, 50)] });
    expect(chooseMode(odd, screen(1920, 1080, 144))).toMatchObject({ mode: mode(1920, 1080, 50) });
    // A 50 Hz screen gets 50 when the display has it.
    expect(chooseMode(odd, screen(1920, 1080, 50))).toMatchObject({ mode: mode(1920, 1080, 50) });
  });

  it("changes nothing when the display is in that mode already", () => {
    expect(chooseMode(display(), screen(1920, 1080))).toEqual({ keep: expect.stringMatching(/already/) });
  });

  it("changes nothing when the display lists no mode between 600 lines, where games stop fitting, and the most allowed", () => {
    expect(chooseMode(display({ modes: [mode(640, 480), mode(2560, 1440)] }), screen(1280, 720))).toEqual({
      keep: expect.stringMatching(/lists no mode of 600 to 1200 lines/),
    });
    expect(chooseMode(display({ modes: [] }), screen(2560, 1440))).toEqual({ keep: expect.stringMatching(/lists no mode/) });
  });

  it("says why", () => {
    expect(chooseMode(other(), screen(1920, 1080))).toMatchObject({ why: "the buyer's own size" });
    expect(chooseMode(display(), screen(1470, 956, 60, 200))).toMatchObject({
      why: "nearest to the buyer's shape, as sharp as their screen shows within 1200 lines",
    });
    expect(chooseMode(display(), screen(1536, 864))).toMatchObject({ why: "the buyer's shape, the smallest that covers their screen" });
    expect(chooseMode(other(), screen(2560, 1440))).toMatchObject({ why: "the buyer's shape, the largest within 1200 lines" });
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
    await matched.invite({ session: LOCK, minutes: 60, screen: screen(1920, 1200, 144) });
    expect(order).toEqual(["set", "invite"]);
    expect(displays.did).toEqual(["set \\\\.\\DISPLAY1 1920x1200@60"]);
    expect(log.join("\n")).toMatch(/DISPLAY1 \(NVIDIA Tesla T4\) put in 1920x1200 @ 60 Hz/);
    expect(log.join("\n")).toMatch(/the buyer's 1920x1200 screen \(144 Hz\)/);
    expect(log.join("\n")).toMatch(/was 1920x1080 @ 60 Hz/);
  });

  it("puts the display back when the session is closed, after the stream is stopped", async () => {
    const { access, displays, matched } = world();
    await matched.invite({ session: LOCK, minutes: 60, screen: screen(1920, 1200) });
    await matched.close(LOCK);
    expect(access.asked.at(-1)).toBe("close 5b5b5b5b");
    expect(displays.did).toEqual(["set \\\\.\\DISPLAY1 1920x1200@60", "restore"]);
  });

  it("puts the display back even when stopping the stream failed, and still reports that failure", async () => {
    const { access, displays, matched } = world();
    await matched.invite({ session: LOCK, minutes: 60, screen: screen(1920, 1200) });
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
    await matched.invite({ session: LOCK, minutes: 60, screen: screen(1920, 1200) });
    await matched.invite({ session: LOCK_2, minutes: 60, screen: screen(1920, 1200) });
    await matched.close(LOCK);
    expect(displays.did).toEqual(["set \\\\.\\DISPLAY1 1920x1200@60", "set \\\\.\\DISPLAY1 1920x1200@60"]);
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
      await matched.invite({ session: LOCK, minutes: 60, screen: screen(1920, 1200) });
      expect(access.live).toBeDefined();
      expect(log.join("\n")).toMatch(/keeps its mode/);
    }
  });

  it("does not fail a close over a display that could not be put back", async () => {
    const { displays, log, matched } = world();
    await matched.invite({ session: LOCK, minutes: 60, screen: screen(1920, 1200) });
    displays.restoreFails = true;
    await matched.close(LOCK);
    expect(log.join("\n")).toMatch(/could not be put back/);
  });

  it("changes no display that is drawn by the software renderer", async () => {
    const { access, displays, log, matched } = world();
    displays.shown = [display({ card: "Microsoft Basic Display Adapter" })];
    await matched.invite({ session: LOCK, minutes: 60, screen: screen(1920, 1200) });
    expect(displays.did).toEqual([]);
    expect(access.live).toBeDefined();
    expect(log.join("\n")).toMatch(/graphics card/);
  });

  it("warns on a Steam-only machine whose NVIDIA display is not the main one, where Steam opens", async () => {
    const { displays, log, matched } = world(true);
    displays.shown = [display({ primary: false }), display({ device: "\\\\.\\DISPLAY2", card: "Microsoft Basic Display Adapter" })];
    await matched.invite({ session: LOCK, minutes: 60, screen: screen(1920, 1200) });
    expect(log.join("\n")).toMatch(/not Windows' main display/);
    const fine = world(true);
    await fine.matched.invite({ session: LOCK, minutes: 60, screen: screen(1920, 1200) });
    expect(fine.log.join("\n")).not.toMatch(/main display/);
  });

  it("never writes the invitation into the log", async () => {
    const { access, log, matched } = world();
    await matched.invite({ session: LOCK, minutes: 60, screen: screen(1920, 1200) });
    expect(log.join("\n")).not.toContain(access.next.pin);
    expect(log.join("\n")).not.toContain("s3cr3t");
  });
});
