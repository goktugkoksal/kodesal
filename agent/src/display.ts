import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import { win32 } from "node:path";

import type { Screen } from "kodesal-off-chain";

import type { BuyerAccess } from "./access.js";

// The stream is the machine's display as it is: a buyer whose screen has
// another size or shape gets it scaled, or with black bars. So for each
// session the display on the graphics card is put in the mode nearest to the
// buyer's screen, and put back when the session ends.
//
// MoonlightWeb can do this itself ("Match my screen"), but only for its
// owner's own sessions. A guest who comes in through an invitation, as every
// buyer does, gets the display as it is, in a fixed profile (v0.5.0,
// backend/src/main.cpp, the player's /start): 720, 1080 or 1440 lines, never
// more than the display has, in the display's shape, at 60 frames a second.
// That is why the refresh rate aimed for is 60, whatever the buyer's screen
// can do.
//
// A screen is told in CSS pixels with its pixel ratio. The display follows
// the CSS size and shape; the ratio only says how much sharper than that the
// screen can show. Device pixels alone mislead: a MacBook that draws at
// 2940x1912 is a 16:10 screen of 1470x956 points, and a 2560x1440 display for
// it is both the wrong shape and more than the link should carry. So a mode
// also has a most number of lines (STREAM_MAX_LINES, 1200 unless set), which
// keeps the bandwidth and the encoder's load sane over long distances.
//
// Windows changes a display's mode only for a program in the session that
// display belongs to, and the agent runs as SYSTEM, outside it. So the change
// is made by display-mode.ps1, which a scheduled task starts in the session
// of the account that plays (the set-up script registers it); the agent
// leaves it a request in a folder and reads its answer there. The change is
// not written to the registry: "put back" is Windows' own return to the mode
// it keeps, which also holds after a restart of the agent or of the machine.
//
// The same helper starts the game a buyer picked (games.ts): a program is
// started on a desktop only from inside that desktop's session, too.

export type Mode = { width: number; height: number; hz: number };

export type Display = {
  /** As Windows names it: \\.\DISPLAY1 */
  device: string;
  /** The graphics card it is on. */
  card: string;
  /** Windows' main display, where programs open. */
  primary: boolean;
  current: Mode;
  /** Every mode its driver lists. */
  modes: Mode[];
};

/** What matching needs of the machine; faked in tests. */
export interface DisplaySystem {
  /** The displays that are part of the desktop. */
  displays(): Promise<Display[]>;
  set(device: string, mode: Mode): Promise<void>;
  /** Every display back in the mode Windows keeps for it. */
  restore(): Promise<void>;
}

/** The frame rate an invitation's stream has. */
const STREAM_FPS = 60;
/** Below this, games and Steam's own pages stop fitting. */
const MIN_LINES = 600;
/** The most lines a mode has unless STREAM_MAX_LINES says otherwise. */
export const DEFAULT_MAX_LINES = 1200;
/** Two sizes are of one shape when their ratios differ by no more than this. */
const SAME_SHAPE = 0.005;

/** Windows' software renderer and its stand-in display driver: no card to encode a stream. */
export const SOFTWARE_RENDERER = /basic render|basic display|software|warp|llvmpipe/i;

const size = (mode: { width: number; height: number }) => `${mode.width}x${mode.height}`;
const written = (mode: Mode) => `${size(mode)} @ ${mode.hz} Hz`;

/**
 * The display whose mode follows the buyer: on an NVIDIA card first, else on
 * any card that is not Windows' software renderer; the main display when a
 * card has several. The same rule the app of an invitation is chosen by.
 */
export function chooseDisplay(displays: Display[]): { display: Display } | { problem: string } {
  const real = displays
    .filter((display) => display.card !== "" && !SOFTWARE_RENDERER.test(display.card))
    .sort((a, b) => Number(b.primary) - Number(a.primary));
  const display = real.find((one) => /nvidia/i.test(one.card)) ?? real[0];
  if (display !== undefined) return { display };
  const each = displays.map((one) => `${one.device} (${one.card || "no card named"})`).join(", ") || "none";
  return { problem: `no display is on a graphics card: ${each}` };
}

/**
 * The mode to put `display` in for a buyer's screen, with the reason as the
 * log gives it, or why it keeps the mode it has.
 *
 * Of the sizes the display lists, lying down, with 600 to `maxLines` lines:
 * those whose shape is nearest to the screen's. Among them the buyer's own
 * size in CSS pixels; else, on a screen that shows more pixels than that, the
 * largest that covers it and is no sharper than the screen; else the smallest
 * that covers it; else the largest there is. The refresh rate is the listed
 * one nearest to 60 (to the screen's own, when that is lower), the higher of
 * two equally near.
 */
export function chooseMode(
  display: Display,
  screen: Screen,
  maxLines = DEFAULT_MAX_LINES,
): { mode: Mode; why: string } | { keep: string } {
  type Size = { width: number; height: number };
  const aim = { width: Math.max(screen.width, screen.height), height: Math.min(screen.width, screen.height) };
  const sharper = Math.max(1, screen.scale / 100);
  const shape = aim.width / aim.height;

  const sizes = new Map<string, Size>();
  for (const { width, height } of display.modes) {
    if (width >= height && height >= MIN_LINES && height <= maxLines) sizes.set(`${width}x${height}`, { width, height });
  }
  if (sizes.size === 0) return { keep: `it lists no mode of ${MIN_LINES} to ${maxLines} lines` };

  const off = (one: Size) => Math.abs(one.width / one.height - shape) / shape;
  const nearest = Math.min(...[...sizes.values()].map(off));
  const area = (one: Size) => one.width * one.height;
  const shaped = [...sizes.values()].filter((one) => off(one) <= nearest + SAME_SHAPE).sort((a, b) => area(a) - area(b));
  const covers = shaped.filter((one) => one.width >= aim.width && one.height >= aim.height);
  const shown = covers.filter((one) => one.width <= aim.width * sharper && one.height <= aim.height * sharper);
  const chosen = shown.at(-1) ?? covers[0] ?? shaped.at(-1)!;

  const how =
    shown.length > 0
      ? `as sharp as their screen shows within ${maxLines} lines`
      : covers.length > 0
        ? "the smallest that covers their screen"
        : `the largest within ${maxLines} lines`;
  const why =
    chosen.width === aim.width && chosen.height === aim.height
      ? "the buyer's own size"
      : `${nearest <= SAME_SHAPE ? "the buyer's shape" : "nearest to the buyer's shape"}, ${how}`;

  const wanted = Math.min(screen.hz, STREAM_FPS);
  const rates = display.modes
    .filter((one) => one.width === chosen.width && one.height === chosen.height)
    .map((one) => one.hz)
    .sort((a, b) => Math.abs(a - wanted) - Math.abs(b - wanted) || b - a);
  const mode = { ...chosen, hz: rates[0]! };
  const { current } = display;
  if (current.width === mode.width && current.height === mode.height && current.hz === mode.hz) {
    return { keep: `it is already in ${written(mode)}` };
  }
  return { mode, why };
}

/**
 * `access`, with the display on the graphics card put in the buyer's mode
 * before their invitation is made, and put back when their session is
 * closed. Neither holds a session up: a display that cannot be changed is
 * streamed as it is, and both are said in the log.
 */
export function withDisplayMatch(
  access: BuyerAccess,
  system: DisplaySystem,
  options: {
    log(line: string): void;
    /** Steam opens on Windows' main display, so the display streamed must be that one. */
    steamOnly?: boolean;
    /** The most lines a mode may have; 1200 when unset. */
    maxLines?: number;
  },
): BuyerAccess {
  const { log } = options;
  // The session whose buyer the display is set for, as far as this process did it.
  let holder: string | undefined;

  async function match(id: string, screen: Screen | undefined): Promise<void> {
    if (screen === undefined) {
      log(`${id}: the buyer's screen is not known; the display keeps its mode`);
      return;
    }
    const ratio = screen.scale === 100 ? "" : `x${screen.scale / 100}, `;
    const asked = `the buyer's ${size(screen)} screen (${ratio}${screen.hz} Hz)`;
    try {
      const found = chooseDisplay(await system.displays());
      if ("problem" in found) {
        log(`${id}: ${found.problem}; nothing is changed for ${asked}`);
        return;
      }
      const { display } = found;
      const name = `${display.device} (${display.card})`;
      if (options.steamOnly && !display.primary) {
        log(
          `${id}: ${name} is not Windows' main display, and Steam opens on the main one: ` +
            'make it the main display in Windows\' display settings ("Make this my main display")',
        );
      }
      const choice = chooseMode(display, screen, options.maxLines);
      if ("keep" in choice) {
        log(`${id}: display ${name} keeps its mode, ${written(display.current)}, for ${asked}: ${choice.keep}`);
        return;
      }
      await system.set(display.device, choice.mode);
      log(
        `${id}: display ${name} put in ${written(choice.mode)} for ${asked} (${choice.why}); ` +
          `it was ${written(display.current)}`,
      );
    } catch (error) {
      log(`${id}: the display keeps its mode for ${asked}: ${(error as Error).message}`);
    }
  }

  return {
    mode: access.mode,
    wantsScreen: true,
    version: () => access.version(),
    joined: () => access.joined(),
    pair: (pin, clientName) => access.pair(pin, clientName),
    async invite(session) {
      holder = session.session;
      // Before the invitation exists: nobody joins a display that is about to change.
      await match(session.session.slice(0, 8), session.screen);
      return access.invite(session);
    },
    async close(session) {
      // A close that comes late for an earlier session: the mode is a newer buyer's.
      const late = holder !== undefined && holder !== session;
      let failure: unknown;
      try {
        await access.close(session);
      } catch (error) {
        failure = error;
      }
      if (!late) {
        try {
          await system.restore();
          log(`${session.slice(0, 8)}: display put back in its own mode`);
        } catch (error) {
          log(`${session.slice(0, 8)}: the display could not be put back in its own mode: ${(error as Error).message}`);
        }
      }
      if (failure !== undefined) throw failure;
    },
  };
}

const DEVICE = /^\\\\\.\\DISPLAY\d{1,3}$/;

/**
 * The helper's answer to request `id`, as displays. Undefined while the file
 * holds something else: an earlier answer, or half of this one. Throws when
 * the helper reports a failure. The file lies where the account that plays
 * can write, so it is read as a stranger's.
 */
export function parseAnswer(text: string, id: string): Display[] | undefined {
  let json: { id?: unknown; ok?: unknown; error?: unknown; displays?: unknown };
  try {
    json = JSON.parse(text.replace(/^\uFEFF/, "")) as typeof json;
  } catch {
    return undefined;
  }
  if (json === null || typeof json !== "object" || json.id !== id) return undefined;
  if (json.ok !== true) {
    const why = typeof json.error === "string" ? json.error.replace(/[^\x20-\x7e]/g, " ").slice(0, 200) : "no reason given";
    throw new Error(`the display helper failed: ${why}`);
  }
  const wrong = new Error("the display helper's answer is not what the helper writes");
  if (!Array.isArray(json.displays) || json.displays.length > 64) throw wrong;
  const mode = (value: unknown): Mode => {
    if (
      !Array.isArray(value) ||
      value.length !== 3 ||
      !value.every((part) => Number.isInteger(part) && part >= 0 && part <= 100_000)
    ) {
      throw wrong;
    }
    const [width, height, hz] = value as [number, number, number];
    return { width, height, hz };
  };
  return (json.displays as Record<string, unknown>[]).map((one) => {
    if (
      one === null ||
      typeof one !== "object" ||
      typeof one.device !== "string" ||
      !DEVICE.test(one.device) ||
      typeof one.card !== "string" ||
      one.card.length > 128 ||
      typeof one.primary !== "boolean" ||
      !Array.isArray(one.modes) ||
      one.modes.length > 5000
    ) {
      throw wrong;
    }
    return {
      device: one.device,
      card: one.card.replace(/[^\x20-\x7e]/g, " ").trim(),
      primary: one.primary,
      current: mode(one.current),
      modes: one.modes.map(mode),
    };
  });
}

const ANSWER_WAIT_MS = 20_000;

/**
 * The machine itself (Windows): each call leaves a request for
 * display-mode.ps1 in `dir`, starts the scheduled task `task` that runs it in
 * the session of the account that plays, and waits for its answer.
 */
export function windowsDisplaySystem(options: { task: string; dir: string }): DisplaySystem & {
  /**
   * Start a Steam game in the session of the account that plays
   * (steam://rungameid/<appid>). The helper's answer says only that Steam was
   * asked, and is no more trusted than its other answers.
   */
  launch(appId: number): Promise<void>;
} {
  const request = win32.join(options.dir, "request.json");
  const result = win32.join(options.dir, "result.json");
  // One at a time: there is one request file.
  let queue: Promise<unknown> = Promise.resolve();

  const ask = (what: {
    action: "list" | "set" | "restore" | "launch";
    device?: string;
    mode?: Mode;
    appId?: number;
  }): Promise<Display[]> => {
    const turn = queue.then(async () => {
      const id = randomBytes(8).toString("hex");
      await rm(result, { force: true });
      await writeFile(
        request,
        JSON.stringify({
          id,
          action: what.action,
          device: what.device ?? "",
          width: what.mode?.width ?? 0,
          height: what.mode?.height ?? 0,
          hz: what.mode?.hz ?? 0,
          appid: what.appId ?? 0,
        }),
        "utf-8",
      );
      const started = await new Promise<string | undefined>((resolve) => {
        execFile("schtasks.exe", ["/Run", "/TN", options.task], { windowsHide: true, timeout: 15_000 }, (error, stdout, stderr) =>
          resolve(error === null ? undefined : `${stdout}${stderr}`.trim().slice(0, 200) || error.message),
        );
      });
      if (started !== undefined) throw new Error(`the task "${options.task}" could not be started: ${started}`);
      const until = Date.now() + ANSWER_WAIT_MS;
      while (Date.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        const text = await readFile(result, "utf-8").catch(() => undefined);
        const displays = text === undefined ? undefined : parseAnswer(text, id);
        if (displays !== undefined) return displays;
      }
      throw new Error(
        `the display helper did not answer in ${ANSWER_WAIT_MS / 1000} s: is the account that plays logged in?`,
      );
    });
    queue = turn.catch(() => undefined);
    return turn;
  };

  return {
    displays: () => ask({ action: "list" }),
    async set(device, mode) {
      await ask({ action: "set", device, mode });
    },
    async restore() {
      await ask({ action: "restore" });
    },
    async launch(appId) {
      await ask({ action: "launch", appId });
    },
  };
}
