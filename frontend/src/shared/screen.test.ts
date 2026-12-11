import { describe, expect, it } from "vitest";

import { hzOf, screenOf } from "./screen";

describe("this screen's size, as the machine is asked for it", () => {
  it("is in device pixels, the longer side first, both even", () => {
    expect(screenOf({ width: 1280, height: 800, devicePixelRatio: 2 })).toEqual({ width: 2560, height: 1600 });
    expect(screenOf({ width: 1920, height: 1080, devicePixelRatio: 1 })).toEqual({ width: 1920, height: 1080 });
    expect(screenOf({ width: 1536, height: 864, devicePixelRatio: 1.25 })).toEqual({ width: 1920, height: 1080 });
    expect(screenOf({ width: 390, height: 844, devicePixelRatio: 3 })).toEqual({ width: 2532, height: 1170 });
    expect(screenOf({ width: 1366, height: 768, devicePixelRatio: 1 })).toEqual({ width: 1366, height: 768 });
    expect(screenOf({ width: 1367, height: 769, devicePixelRatio: 1 })).toEqual({ width: 1366, height: 768 });
  });

  it("is none when the browser tells nothing usable", () => {
    expect(screenOf({ width: 0, height: 0, devicePixelRatio: 1 })).toBeUndefined();
    expect(screenOf({ width: 1920, height: 1080, devicePixelRatio: Number.NaN })).toBeUndefined();
    expect(screenOf({ width: 100, height: 80, devicePixelRatio: 1 })).toBeUndefined();
    expect(screenOf({ width: 20_000, height: 1080, devicePixelRatio: 1 })).toBeUndefined();
  });
});

describe("a screen's refresh rate, from the times of its frames", () => {
  const frames = (ms: number, count = 30) => Array.from({ length: count }, (_, index) => index * ms);

  it("is the usual rate nearest to what was measured", () => {
    expect(hzOf(frames(16.67))).toBe(60);
    expect(hzOf(frames(16.9))).toBe(60);
    expect(hzOf(frames(8.33))).toBe(120);
    expect(hzOf(frames(6.94))).toBe(144);
    expect(hzOf(frames(13.33))).toBe(75);
    expect(hzOf(frames(20))).toBe(50);
  });

  it("is not thrown off by a few frames that came late", () => {
    const times = frames(8.33);
    times[10]! += 40;
    times[20]! += 25;
    expect(hzOf(times)).toBe(120);
  });

  it("is 60 when too little was measured to tell", () => {
    expect(hzOf([])).toBe(60);
    expect(hzOf([0, 16.7, 33.4])).toBe(60);
    expect(hzOf(frames(500))).toBe(60);
  });
});
