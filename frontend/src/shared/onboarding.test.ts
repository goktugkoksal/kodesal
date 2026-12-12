import { describe, expect, it } from "vitest";

import { onboardingSteps, openStep, stepStates } from "./onboarding";

const SELLER = "addr_test1qseller";

describe("where a seller is on their machine's page", () => {
  it("starts at connecting a wallet", () => {
    expect(onboardingSteps({ seller: null, address: undefined, funded: false })).toEqual({
      done: [false, false, false],
      current: 1,
      otherWallet: false,
    });
  });

  it("goes on to price and hours once a wallet is connected", () => {
    expect(onboardingSteps({ seller: null, address: SELLER, funded: false }).current).toBe(2);
  });

  it("asks for the agent's funds once the terms are signed", () => {
    expect(onboardingSteps({ seller: SELLER, address: SELLER, funded: false }).current).toBe(3);
  });

  it("is done once the agent holds enough", () => {
    expect(onboardingSteps({ seller: SELLER, address: SELLER, funded: true }).current).toBe(4);
  });

  it("resumes on reload, before the wallet has reconnected", () => {
    // The machine has a seller and a funded agent: nothing to do, wallet or not.
    expect(onboardingSteps({ seller: SELLER, address: undefined, funded: true }).current).toBe(4);
    // Signed but not funded: back at funding, not at connecting.
    expect(onboardingSteps({ seller: SELLER, address: undefined, funded: false }).current).toBe(3);
  });

  it("stops at the wallet when another one is connected", () => {
    const where = onboardingSteps({ seller: SELLER, address: "addr_test1qother", funded: true });
    expect(where.current).toBe(1);
    expect(where.otherWallet).toBe(true);
  });

  it("does not take funds for signed terms: an unsigned machine with a funded agent still needs its price", () => {
    expect(onboardingSteps({ seller: null, address: SELLER, funded: true }).current).toBe(2);
  });
});

describe("how the steps are drawn", () => {
  it("locks every step after the current one", () => {
    expect(stepStates([true, false, false], 2)).toEqual(["done", "current", "locked"]);
    expect(stepStates([false, false, true], 1)).toEqual(["current", "locked", "done"]);
    expect(stepStates([true, true, true], 4)).toEqual(["done", "done", "done"]);
  });

  it("opens a done step the seller reopened, never a locked one", () => {
    const states = stepStates([true, false, false], 2);
    expect(openStep(2, undefined, states)).toBe(2);
    expect(openStep(2, 1, states)).toBe(1);
    expect(openStep(2, 3, states)).toBe(2);
    expect(openStep(4, 2, stepStates([true, true, true], 4))).toBe(2);
  });
});
