// What this browser's screen is, for the machine's display to be set to: the
// stream then fills the screen instead of being scaled or shown with bars.

/**
 * The screen in device pixels (CSS pixels times the pixel ratio), the longer
 * side first and both sides even, as a display mode is written. Undefined
 * when the browser's numbers are not those of a screen.
 */
export function screenOf(of: {
  width: number;
  height: number;
  devicePixelRatio: number;
}): { width: number; height: number } | undefined {
  const side = (css: number) => Math.round(css * of.devicePixelRatio) & ~1;
  const a = side(of.width);
  const b = side(of.height);
  if (!Number.isFinite(of.width * of.height * of.devicePixelRatio)) return undefined;
  const width = Math.max(a, b);
  const height = Math.min(a, b);
  return width >= 320 && width <= 8192 && height >= 200 ? { width, height } : undefined;
}

/** The refresh rates screens are sold with. */
const RATES = [50, 60, 75, 90, 100, 120, 144, 165, 180, 240, 360];
const FALLBACK_HZ = 60;

/**
 * The refresh rate behind a run of animation-frame times (milliseconds): the
 * usual rate nearest to the median gap between frames. 60 when there are too
 * few frames, or the gaps are those of a page that was not being drawn.
 */
export function hzOf(frameTimes: number[]): number {
  const gaps = frameTimes.slice(1).map((time, index) => time - frameTimes[index]!);
  if (gaps.length < 10) return FALLBACK_HZ;
  const median = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)]!;
  const measured = 1000 / median;
  if (!Number.isFinite(measured) || measured < 40 || measured > 400) return FALLBACK_HZ;
  return RATES.reduce((best, rate) => (Math.abs(rate - measured) < Math.abs(best - measured) ? rate : best));
}

/** Measure this screen's refresh rate over about half a second of frames. */
export function measureHz(frames = 40, giveUpMs = 2_000): Promise<number> {
  return new Promise((resolve) => {
    const times: number[] = [];
    // A tab in the background draws no frames at all.
    const timer = setTimeout(() => resolve(hzOf(times)), giveUpMs);
    const frame = (time: number) => {
      times.push(time);
      if (times.length < frames) return void requestAnimationFrame(frame);
      clearTimeout(timer);
      resolve(hzOf(times));
    };
    requestAnimationFrame(frame);
  });
}
