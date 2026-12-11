import { describe, expect, it } from "vitest";

import { ago, cheapestPerMinute, exampleMinutes, settlement } from "./money";

describe("what a settled session paid", () => {
  it("splits the played minutes between the seller and the platform fee", () => {
    expect(settlement({ lockedLovelace: 12_000_000, pricePerMinute: 200_000, minutes: 23 }, 500)).toEqual({
      played: 4_600_000,
      seller: 4_370_000,
      fee: 230_000,
      back: 7_400_000,
    });
  });

  it("rounds the fee down, as the contract does", () => {
    const paid = settlement({ lockedLovelace: 1_000_000, pricePerMinute: 33_333, minutes: 1 }, 500);
    expect(paid.fee).toBe(1_666);
    expect(paid.seller).toBe(31_667);
    expect(paid.seller + paid.fee + paid.back).toBe(1_000_000);
  });

  it("returns everything when nothing was played", () => {
    expect(settlement({ lockedLovelace: 3_000_000, pricePerMinute: 200_000, minutes: 0 }, 500)).toEqual({
      played: 0,
      seller: 0,
      fee: 0,
      back: 3_000_000,
    });
  });

  it("never pays out more than was locked", () => {
    const paid = settlement({ lockedLovelace: 1_000_000, pricePerMinute: 200_000, minutes: 9 }, 500);
    expect(paid.played).toBe(1_000_000);
    expect(paid.back).toBe(0);
  });
});

describe("the example a rent card shows", () => {
  it("is shorter than the time chosen", () => {
    expect(exampleMinutes(60)).toBe(20);
    expect(exampleMinutes(480)).toBe(20);
    expect(exampleMinutes(15)).toBe(10);
    expect(exampleMinutes(10)).toBe(5);
    expect(exampleMinutes(2)).toBe(1);
  });

  it("has nothing to show for a rental of one minute", () => {
    expect(exampleMinutes(1)).toBeUndefined();
    expect(exampleMinutes(0)).toBeUndefined();
  });
});

describe("how long ago a machine was last seen", () => {
  const now = 1_800_000_000_000;
  it("counts minutes, hours and days", () => {
    expect(ago(now - 12 * 60_000, now)).toBe("12 min ago");
    expect(ago(now - 3 * 3_600_000, now)).toBe("3 h ago");
    expect(ago(now - 2 * 86_400_000, now)).toBe("2 days ago");
    expect(ago(now - 86_400_000, now)).toBe("1 day ago");
  });

  it("does not count below a minute or into the future", () => {
    expect(ago(now - 20_000, now)).toBe("just now");
    expect(ago(now + 5_000, now)).toBe("just now");
  });

  it("says so when the machine was never seen", () => {
    expect(ago(null, now)).toBe("never");
  });
});

describe("the lowest price among machines", () => {
  it("is the smallest price per minute", () => {
    expect(
      cheapestPerMinute([{ pricePerMinute: 500_000 }, { pricePerMinute: 200_000 }, { pricePerMinute: 350_000 }]),
    ).toBe(200_000);
  });

  it("is the only price when one machine is listed", () => {
    expect(cheapestPerMinute([{ pricePerMinute: 200_000 }])).toBe(200_000);
  });

  it("is nothing when no machine is listed, never zero", () => {
    expect(cheapestPerMinute([])).toBeUndefined();
  });
});
