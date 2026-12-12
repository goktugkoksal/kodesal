import { describe, expect, it } from "vitest";

import { billingAt, meterAt, randomElapsed, segmentLevel } from "./clock";

const at = (minutes: number, seconds = 0) => (minutes * 60 + seconds) * 1000;

describe("the example session's clock", () => {
  it("starts 1 to 9 minutes in", () => {
    expect(randomElapsed(() => 0)).toBe(at(1));
    expect(randomElapsed(() => 0.999999)).toBe(at(9, 59));
    for (let i = 0; i < 200; i++) {
      const elapsed = randomElapsed();
      expect(elapsed).toBeGreaterThanOrEqual(at(1));
      expect(elapsed).toBeLessThan(at(10));
    }
  });

  it("lights one segment per whole minute and fades the next in", () => {
    expect(meterAt(at(3, 12))).toEqual({ lit: 3, fade: 0.2 });
    expect(segmentLevel(2, at(3, 12))).toBe(1);
    expect(segmentLevel(3, at(3, 12))).toBe(0.2);
    expect(segmentLevel(4, at(3, 12))).toBe(0);
  });

  it("starts over after the twelfth segment", () => {
    expect(meterAt(at(11, 59)).lit).toBe(11);
    expect(meterAt(at(12))).toEqual({ lit: 0, fade: 0 });
    expect(meterAt(at(27, 30))).toEqual({ lit: 3, fade: 0.5 });
  });

  it("ticks the time every second and bills whole minutes only", () => {
    expect(billingAt(at(3, 12), 200_000)).toEqual({ time: "03:12", billedLovelace: 600_000 });
    expect(billingAt(at(3, 59) + 999, 200_000)).toEqual({ time: "03:59", billedLovelace: 600_000 });
    expect(billingAt(at(4), 200_000)).toEqual({ time: "04:00", billedLovelace: 800_000 });
    expect(billingAt(at(14, 5), 200_000).time).toBe("14:05");
  });

  it("agrees with the meter on the minute", () => {
    for (const elapsed of [at(1), at(5, 59), at(9, 1)]) {
      expect(billingAt(elapsed, 1).billedLovelace).toBe(meterAt(elapsed).lit);
    }
  });
});
