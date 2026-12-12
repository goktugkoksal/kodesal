import { describe, expect, it } from "vitest";

import { checkEscrow, type Escrow, type ListingTerms } from "./checks.js";

const NOW = 1_800_000_000_000;
const CLAIM_KEY = "ab".repeat(28);
const SELLER = "addr_test1seller";

const listing: ListingTerms = {
  id: "t4",
  seller: SELLER,
  claimKey: CLAIM_KEY,
  pricePerMinute: 200_000,
  maxMinutes: 180,
};

const escrow = (over: Partial<Escrow> = {}, datum: Partial<Escrow["datum"]> = {}): Escrow => ({
  lockTxHash: "5b".repeat(32),
  outputIndex: 0,
  lovelace: 12_000_000n,
  onlyAda: true,
  datum: {
    buyer: "addr_test1buyer",
    seller: SELLER,
    sessionVk: "cd".repeat(32),
    claimKey: CLAIM_KEY,
    pricePerMinute: 200_000n,
    maxMinutes: 60,
    deadline: NOW + 90 * 60_000,
    listingId: "t4",
    ...datum,
  },
  ...over,
});

const check = (subject: Escrow, terms: ListingTerms | undefined = listing) =>
  checkEscrow(subject, terms, { claimKey: CLAIM_KEY, seller: SELLER, at: NOW });

describe("the checks before a session", () => {
  it("pass an escrow locked on the listing's terms", () => {
    expect(check(escrow())).toBeUndefined();
  });

  it("refuse everything while the agent has no seller, whatever the escrow and listing say", () => {
    const nobody = { claimKey: CLAIM_KEY, seller: "", at: NOW };
    expect(checkEscrow(escrow(), listing, nobody)).toMatch(/no seller/);
    expect(checkEscrow(escrow({}, { seller: "" }), { ...listing, seller: "" }, nobody)).toMatch(/no seller/);
  });

  it("refuse a listing no seller has signed for", () => {
    expect(check(escrow(), { ...listing, seller: null })).toMatch(/does not belong/);
  });

  it("refuse a listing the marketplace gives to another seller than the one the agent is bound to", () => {
    const moved = { ...listing, seller: "addr_test1other" };
    expect(check(escrow({}, { seller: "addr_test1other" }), moved)).toMatch(/does not belong/);
  });

  it("refuse a lock whose buyer is the agent's own seller, under any address of that wallet", () => {
    // Real addresses: who a wallet is comes from the payment key inside them.
    const seller =
      "addr_test1qqvac68wn9x4ejqj605hq5ldcaera5y95x8p7l584cy6j4l534lvluaqh5xljx3akufsgmfctjn4c6elsxpekhfln42q8ykfpn";
    const sellerBare = "addr_test1vqvac68wn9x4ejqj605hq5ldcaera5y95x8p7l584cy6j4cv88j7v";
    const buyer =
      "addr_test1qrx74r972hha4usn5xzlez2e6n6z8wk9uhkl4ytl48equufzfsnqyaa8ahx3yt49xt6vcd5fxcquaph833jwf32n3ffqrjertm";
    const own = { claimKey: CLAIM_KEY, seller, at: NOW };
    const terms = { ...listing, seller };
    expect(checkEscrow(escrow({}, { seller, buyer }), terms, own)).toBeUndefined();
    expect(checkEscrow(escrow({}, { seller, buyer: seller }), terms, own)).toMatch(/self-rental/);
    expect(checkEscrow(escrow({}, { seller, buyer: sellerBare }), terms, own)).toMatch(/self-rental/);
    expect(checkEscrow(escrow({}, { seller, buyer: sellerBare }), terms, own)).toMatch(/refunded after its deadline/);
  });

  it("refuse a lock while the seller has paused the machine, and pass it again afterwards", () => {
    expect(check(escrow(), { ...listing, paused: true })).toMatch(/paused/);
    expect(check(escrow(), { ...listing, paused: false })).toBeUndefined();
  });

  it("pass the longest rental the listing allows, locked exactly", () => {
    expect(
      check(escrow({ lovelace: 36_000_000n }, { maxMinutes: 180, deadline: NOW + 190 * 60_000 })),
    ).toBeUndefined();
  });

  it.each<[string, Escrow, RegExp]>([
    ["another seller", escrow({}, { seller: "addr_test1other" }), /seller/],
    ["another price", escrow({}, { pricePerMinute: 199_999n }), /price/],
    ["less locked than the rental costs", escrow({ lovelace: 11_999_999n }), /locks/],
    ["a native token next to the ADA", escrow({ onlyAda: false }), /only ADA/],
    ["a session key that is not 32 bytes", escrow({}, { sessionVk: "cd".repeat(31) }), /session key/],
    ["a session key that is not hex", escrow({}, { sessionVk: "zz".repeat(32) }), /session key/],
    ["another agent's claim key", escrow({}, { claimKey: "ef".repeat(28) }), /claim key/],
    ["no minutes", escrow({}, { maxMinutes: 0 }), /minutes/],
    ["more minutes than the listing rents", escrow({ lovelace: 99_000_000n }, { maxMinutes: 181, deadline: NOW + 300 * 60_000 }), /minutes/],
    // The session may run its 60 minutes; the claim needs time after that.
    ["a deadline too soon to claim after the session", escrow({}, { deadline: NOW + 70 * 60_000 - 1 }), /deadline/],
    ["a deadline more than a day after the session", escrow({}, { deadline: NOW + (60 + 24 * 60) * 60_000 + 1 }), /deadline/],
  ])("refuse %s", (_, subject, why) => {
    expect(check(subject)).toMatch(why);
  });

  it("accept the deadline at both of its bounds", () => {
    expect(check(escrow({}, { deadline: NOW + 70 * 60_000 }))).toBeUndefined();
    expect(check(escrow({}, { deadline: NOW + (60 + 24 * 60) * 60_000 }))).toBeUndefined();
  });

  it("refuse an escrow for a listing the backend does not know", () => {
    expect(checkEscrow(escrow(), undefined, { claimKey: CLAIM_KEY, seller: SELLER, at: NOW })).toMatch(/listing/);
  });

  it("refuse a listing that is not this agent's or not this seller's", () => {
    expect(check(escrow(), { ...listing, claimKey: "ef".repeat(28) })).toMatch(/listing/);
    expect(check(escrow(), { ...listing, seller: "addr_test1other" })).toMatch(/listing/);
  });

  it("refuse an escrow whose datum names a listing other than the one it is checked against", () => {
    expect(check(escrow({}, { listingId: "other" }))).toMatch(/listing/);
  });
});
