import { describe, expect, it } from "vitest";

import {
  adaNumber,
  exactAda,
  exactLovelace,
  formatAda,
  formatAdaPerHour,
  formatAdaPerMin,
  perHourNumber,
  perMinuteNumber,
} from "./format";

describe("ADA amounts", () => {
  it("always have exactly two decimals", () => {
    expect(formatAda(16_666_667)).toBe("16.67 ADA");
    expect(formatAda(19_999_980)).toBe("20.00 ADA");
    expect(formatAda(969_750)).toBe("0.97 ADA");
    expect(formatAda(3_166_664)).toBe("3.17 ADA");
    expect(formatAda(12_000_000)).toBe("12.00 ADA");
    expect(formatAda(0)).toBe("0.00 ADA");
  });

  it("group thousands and never read as minus zero", () => {
    expect(adaNumber(1_234_500_000)).toBe("1,234.50");
    expect(adaNumber(-1)).toBe("0.00");
  });
});

describe("prices", () => {
  it("per minute have two to three decimals", () => {
    expect(formatAdaPerMin(333_333)).toBe("0.333 ADA/min");
    expect(formatAdaPerMin(200_000)).toBe("0.20 ADA/min");
    expect(perMinuteNumber(1_000_000)).toBe("1.00");
    expect(perMinuteNumber(16_667)).toBe("0.017");
  });

  it("per hour have two decimals, none when whole", () => {
    expect(formatAdaPerHour(333_333)).toBe("20 ADA/h");
    expect(formatAdaPerHour(325_000)).toBe("19.50 ADA/h");
    expect(perHourNumber(200_000)).toBe("12");
    expect(perHourNumber(16_667)).toBe("1");
    expect(perHourNumber(16_000)).toBe("0.96");
  });

  it("per hour can stand in a number input", () => {
    expect(Number(perHourNumber(500_000_000))).toBe(30_000);
  });
});

describe("exact amounts for On-chain details", () => {
  it("keep every lovelace", () => {
    expect(exactAda(19_999_980)).toBe("19.999980");
    expect(exactAda(333_333)).toBe("0.333333");
    expect(exactAda(-5)).toBe("-0.000005");
    expect(exactLovelace(19_999_980)).toBe("19,999,980 lovelace");
  });
});
