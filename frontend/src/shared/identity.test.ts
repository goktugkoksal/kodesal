import { describe, expect, it } from "vitest";

import { HANDLE_POLICY, handleIn, lovelaceIn, networkName, ownsListing } from "./identity";

const hex = (text: string) => Array.from(text, (char) => char.charCodeAt(0).toString(16).padStart(2, "0")).join("");
const asset = (unit: string, quantity = "1") => ({ unit, quantity });

describe("a wallet's ADA Handle", () => {
  it("is read from a handle token, old style or CIP-68", () => {
    expect(handleIn([asset("lovelace", "5000000"), asset(HANDLE_POLICY + hex("goktug"))])).toBe("goktug");
    expect(handleIn([asset(`${HANDLE_POLICY}000de140${hex("play.meter")}`)])).toBe("play.meter");
  });

  it("is none for a wallet that holds none, or only another policy's tokens", () => {
    expect(handleIn([asset("lovelace", "5000000")])).toBeUndefined();
    expect(handleIn([asset("ab".repeat(28) + hex("goktug"))])).toBeUndefined();
    expect(handleIn([])).toBeUndefined();
  });

  it("is not a reference token, a virtual handle, or a name that is no handle", () => {
    expect(handleIn([asset(`${HANDLE_POLICY}000643b0${hex("goktug")}`)])).toBeUndefined();
    expect(handleIn([asset(`${HANDLE_POLICY}00000000${hex("sub@goktug")}`)])).toBeUndefined();
    expect(handleIn([asset(HANDLE_POLICY + hex("<b>x</b>"))])).toBeUndefined();
    expect(handleIn([asset(HANDLE_POLICY)])).toBeUndefined();
    expect(handleIn([asset(HANDLE_POLICY + hex("gone"), "0")])).toBeUndefined();
  });

  it("is the shortest of several, then the first by the alphabet", () => {
    const held = [asset(HANDLE_POLICY + hex("zeta")), asset(HANDLE_POLICY + hex("longer-name")), asset(HANDLE_POLICY + hex("beta"))];
    expect(handleIn(held)).toBe("beta");
  });
});

describe("a wallet's balance", () => {
  it("is the lovelace among its assets", () => {
    expect(lovelaceIn([asset("ab".repeat(30), "3"), asset("lovelace", "12500000")])).toBe(12_500_000);
    expect(lovelaceIn([])).toBe(0);
  });
});

describe("renting your own machine", () => {
  const KEY = "19dc68ee994d5cc812d3e97053edc7723ed085a18e1f7e87ae09a957";

  it("is told by the wallet's payment key being the seller's", () => {
    expect(ownsListing(KEY, { sellerKey: KEY })).toBe(true);
    expect(ownsListing(KEY, { sellerKey: "cd".repeat(28) })).toBe(false);
  });

  it("is nobody's with no wallet connected, and for a machine with no seller", () => {
    expect(ownsListing(undefined, { sellerKey: KEY })).toBe(false);
    expect(ownsListing(KEY, { sellerKey: null })).toBe(false);
    expect(ownsListing(undefined, { sellerKey: null })).toBe(false);
  });
});

describe("a network's name", () => {
  it("is written with a capital", () => {
    expect(networkName("preprod")).toBe("Preprod");
  });
});
