import { describe, expect, it } from "vitest";

import { fundingOutputs } from "./web.js";

const ADA = 1_000_000n;

describe("funding an agent", () => {
  it("sends 5 ADA of collateral next to the rest", () => {
    expect(fundingOutputs(10n * ADA)).toEqual([5n * ADA, 5n * ADA]);
    expect(fundingOutputs(7n * ADA)).toEqual([5n * ADA, 2n * ADA]);
    expect(fundingOutputs(50n * ADA)).toEqual([5n * ADA, 45n * ADA]);
  });

  it("sends one output when there is not enough for both", () => {
    expect(fundingOutputs(7n * ADA - 1n)).toEqual([7n * ADA - 1n]);
    expect(fundingOutputs(2n * ADA)).toEqual([2n * ADA]);
  });

  it("refuses less than 2 ADA", () => {
    expect(() => fundingOutputs(2n * ADA - 1n)).toThrow(/at least 2 ADA/);
    expect(() => fundingOutputs(0n)).toThrow();
  });
});
