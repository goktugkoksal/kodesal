import { MeshWallet, deserializeAddress } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { encodeReceipt, generateSessionKey, signReceipt, verifyReceipt } from "./receipt.js";
import {
  type AgentReport,
  type ListingNote,
  type SellerTerms,
  listingNoteSigner,
  signAgentReport,
  signListingNote,
  signSellerTerms,
  verifySellerTerms,
  signEnd,
  signInviteRequest,
  signPin,
  signGame,
  signScreen,
  verifyAgentReport,
  verifyEnd,
  verifyInviteRequest,
  verifyPin,
  verifyGame,
  verifyScreen,
  isRating,
  signRating,
  signRatingWithWallet,
  verifyRating,
  verifyRatingByWallet,
} from "./signals.js";

const LOCK = "5b".repeat(32);
const OTHER_LOCK = "6c".repeat(32);
const key = generateSessionKey();
const stranger = generateSessionKey();

describe("the buyer's PIN", () => {
  it("verifies against the session key that signed it", () => {
    expect(verifyPin(key.publicKey, LOCK, "4821", signPin(key.secretKey, LOCK, "4821"))).toBe(true);
  });

  it("is not another key's, another PIN's, or another session's", () => {
    const signature = signPin(key.secretKey, LOCK, "4821");
    expect(verifyPin(stranger.publicKey, LOCK, "4821", signature)).toBe(false);
    expect(verifyPin(key.publicKey, LOCK, "4822", signature)).toBe(false);
    expect(verifyPin(key.publicKey, OTHER_LOCK, "4821", signature)).toBe(false);
  });

  it("is four digits", () => {
    for (const pin of ["", "123", "12345", "12a4", " 1234"]) {
      expect(() => signPin(key.secretKey, LOCK, pin)).toThrow(/four digits/);
      expect(verifyPin(key.publicKey, LOCK, pin, "00".repeat(64))).toBe(false);
    }
  });

  it("answers false for a malformed signature", () => {
    expect(verifyPin(key.publicKey, LOCK, "4821", "zz")).toBe(false);
  });
});

describe("the game the buyer picked", () => {
  it("verifies against the session key that signed it", () => {
    expect(verifyGame(key.publicKey, LOCK, 730, signGame(key.secretKey, LOCK, 730))).toBe(true);
  });

  it("does not verify for another key, another session or another game", () => {
    const signature = signGame(key.secretKey, LOCK, 730);
    expect(verifyGame(stranger.publicKey, LOCK, 730, signature)).toBe(false);
    expect(verifyGame(key.publicKey, OTHER_LOCK, 730, signature)).toBe(false);
    expect(verifyGame(key.publicKey, LOCK, 731, signature)).toBe(false);
    expect(verifyGame(key.publicKey, LOCK, 7300, signature)).toBe(false);
  });

  it("is refused when it is not a Steam app id", () => {
    for (const bad of [0, -730, 7.3, 2 ** 32, Number.NaN]) {
      expect(() => signGame(key.secretKey, LOCK, bad)).toThrow();
      expect(verifyGame(key.publicKey, LOCK, bad, signGame(key.secretKey, LOCK, 730))).toBe(false);
    }
  });
});

describe("the buyer's screen", () => {
  const screen = { width: 1470, height: 956, hz: 120, scale: 200 };

  it("verifies against the session key that signed it", () => {
    expect(verifyScreen(key.publicKey, LOCK, screen, signScreen(key.secretKey, LOCK, screen))).toBe(true);
  });

  it("does not verify for another key, another session or another size", () => {
    const signature = signScreen(key.secretKey, LOCK, screen);
    expect(verifyScreen(stranger.publicKey, LOCK, screen, signature)).toBe(false);
    expect(verifyScreen(key.publicKey, OTHER_LOCK, screen, signature)).toBe(false);
    expect(verifyScreen(key.publicKey, LOCK, { ...screen, width: 2562 }, signature)).toBe(false);
    expect(verifyScreen(key.publicKey, LOCK, { ...screen, height: 1440 }, signature)).toBe(false);
    expect(verifyScreen(key.publicKey, LOCK, { ...screen, hz: 60 }, signature)).toBe(false);
    expect(verifyScreen(key.publicKey, LOCK, { ...screen, scale: 100 }, signature)).toBe(false);
  });

  it("is refused when it is not a screen a browser can have", () => {
    for (const bad of [
      { ...screen, width: 100 },
      { ...screen, height: 20_000 },
      { ...screen, hz: 0 },
      { ...screen, scale: 0 },
      { ...screen, scale: 1.5 },
      { width: 2560, height: 1600, hz: 120 },
      { ...screen, width: 1920.5 },
      { width: "1920", height: 1080, hz: 60 } as never,
    ]) {
      expect(() => signScreen(key.secretKey, LOCK, bad)).toThrow(/screen/);
      expect(verifyScreen(key.publicKey, LOCK, bad, "00".repeat(64))).toBe(false);
    }
  });

  it("is not a PIN, and a PIN is not a screen", () => {
    expect(verifyScreen(key.publicKey, LOCK, screen, signPin(key.secretKey, LOCK, "4821"))).toBe(false);
  });
});

describe("the buyer's end signal", () => {
  it("verifies against the session key that signed it", () => {
    expect(verifyEnd(key.publicKey, LOCK, signEnd(key.secretKey, LOCK))).toBe(true);
  });

  it("is not another key's or another session's", () => {
    const signature = signEnd(key.secretKey, LOCK);
    expect(verifyEnd(stranger.publicKey, LOCK, signature)).toBe(false);
    expect(verifyEnd(key.publicKey, OTHER_LOCK, signature)).toBe(false);
  });
});

describe("the buyer's request for the invite", () => {
  const AT = 1_800_000_000_000;

  it("verifies against the session key that signed it", () => {
    const signature = signInviteRequest(key.secretKey, LOCK, AT);
    expect(verifyInviteRequest(key.publicKey, LOCK, AT, signature)).toBe(true);
  });

  it("is not another key's, another session's or another moment's", () => {
    const signature = signInviteRequest(key.secretKey, LOCK, AT);
    expect(verifyInviteRequest(stranger.publicKey, LOCK, AT, signature)).toBe(false);
    expect(verifyInviteRequest(key.publicKey, OTHER_LOCK, AT, signature)).toBe(false);
    expect(verifyInviteRequest(key.publicKey, LOCK, AT + 1, signature)).toBe(false);
  });

  it("is not an end signal or a PIN under another name", () => {
    expect(verifyInviteRequest(key.publicKey, LOCK, AT, signEnd(key.secretKey, LOCK))).toBe(false);
    expect(verifyEnd(key.publicKey, LOCK, signInviteRequest(key.secretKey, LOCK, AT))).toBe(false);
  });

  it("carries a whole number of milliseconds", () => {
    for (const at of [1.5, -1, Number.NaN]) {
      expect(() => signInviteRequest(key.secretKey, LOCK, at)).toThrow(/time/);
      expect(verifyInviteRequest(key.publicKey, LOCK, at, "00".repeat(64))).toBe(false);
    }
  });
});

describe("signals and receipts", () => {
  const receipt = { escrowRef: { txHash: LOCK, outputIndex: 0 }, minutes: 4821 };

  it("cannot stand in for each other", () => {
    expect(verifyReceipt(key.publicKey, receipt, signPin(key.secretKey, LOCK, "4821"))).toBe(false);
    expect(verifyReceipt(key.publicKey, receipt, signEnd(key.secretKey, LOCK))).toBe(false);
    expect(verifyPin(key.publicKey, LOCK, "4821", signReceipt(key.secretKey, receipt))).toBe(false);
    expect(verifyEnd(key.publicKey, LOCK, signPin(key.secretKey, LOCK, "4821"))).toBe(false);
  });

  it("never share a first byte: a receipt is CBOR, a signal is text", () => {
    expect(encodeReceipt(receipt)[0]).toBe(0xd8);
  });
});

describe("an agent's report", () => {
  const report: AgentReport = { lockTxHash: LOCK, kind: "claimed", detail: "ab".repeat(32), at: 1_800_000_000_000 };

  const wallet = async (accountIndex: number) => {
    const made = new MeshWallet({
      networkId: 0,
      key: { type: "mnemonic", words: "solution,".repeat(24).split(",").slice(0, 24) },
      accountIndex,
    });
    await made.init();
    const address = await made.getChangeAddress();
    return { made, address, keyHash: deserializeAddress(address).pubKeyHash };
  };

  it("verifies against the claim key of the wallet that signed it", async () => {
    const agent = await wallet(3);
    const signature = await signAgentReport(agent.made, agent.address, report);
    expect(await verifyAgentReport(report, signature, agent.keyHash)).toBe(true);
  });

  it("is refused for another claim key", async () => {
    const agent = await wallet(3);
    const seller = await wallet(2);
    const signature = await signAgentReport(agent.made, agent.address, report);
    expect(await verifyAgentReport(report, signature, seller.keyHash)).toBe(false);
  });

  it("is refused when any field was changed after signing", async () => {
    const agent = await wallet(3);
    const signature = await signAgentReport(agent.made, agent.address, report);
    const changes: Partial<AgentReport>[] = [
      { lockTxHash: OTHER_LOCK },
      { kind: "ended" },
      { detail: "cd".repeat(32) },
      { at: report.at + 1 },
    ];
    for (const change of changes) {
      expect(await verifyAgentReport({ ...report, ...change }, signature, agent.keyHash)).toBe(false);
    }
  });

  it("answers false for a malformed signature", async () => {
    const agent = await wallet(3);
    expect(await verifyAgentReport(report, { key: "00", signature: "00" }, agent.keyHash)).toBe(false);
  });
});

const testWallet = async (accountIndex: number) => {
  const made = new MeshWallet({
    networkId: 0,
    key: { type: "mnemonic", words: "solution,".repeat(24).split(",").slice(0, 24) },
    accountIndex,
  });
  await made.init();
  const address = await made.getChangeAddress();
  return { made, address, keyHash: deserializeAddress(address).pubKeyHash };
};

describe("what an agent says about its machine", () => {
  const note: ListingNote = { kind: "heartbeat", at: 1_800_000_000_000, detail: '{"lovelace":7000000}' };

  it("names the key that signed it", async () => {
    const agent = await testWallet(3);
    const signature = await signListingNote(agent.made, agent.address, note);
    expect(await listingNoteSigner(note, signature)).toBe(agent.keyHash);
  });

  it("names nobody when anything in it was changed", async () => {
    const agent = await testWallet(3);
    const signature = await signListingNote(agent.made, agent.address, note);
    const changes: Partial<ListingNote>[] = [{ kind: "describe" }, { at: note.at + 1 }, { detail: '{"lovelace":9000000}' }];
    for (const change of changes) {
      expect(await listingNoteSigner({ ...note, ...change }, signature)).toBeUndefined();
    }
  });

  it("names nobody for a signature that is none, or one over a session report", async () => {
    const agent = await testWallet(3);
    expect(await listingNoteSigner(note, { key: "00", signature: "00" })).toBeUndefined();
    const report: AgentReport = { lockTxHash: LOCK, kind: "claimed", detail: note.detail, at: note.at };
    const signature = await signAgentReport(agent.made, agent.address, report);
    expect(await listingNoteSigner(note, signature)).toBeUndefined();
  });
});

describe("a seller's terms", () => {
  const terms = async (): Promise<{ seller: Awaited<ReturnType<typeof testWallet>>; terms: SellerTerms }> => {
    const seller = await testWallet(2);
    return {
      seller,
      terms: {
        claimKey: "ab".repeat(28),
        payout: seller.address,
        listingId: "pc-abababababab",
        pricePerMinute: 200_000,
        maxMinutes: 180,
        openFrom: 0,
        openTo: 0,
        name: "Corner desk",
        at: 1_800_000_000_000,
        paused: false,
      },
    };
  };

  it("verify when the wallet of the payout address signed them", async () => {
    const { seller, terms: signed } = await terms();
    const signature = await signSellerTerms(seller.made, seller.address, signed);
    expect(await verifySellerTerms(signed, signature)).toBe(true);
  });

  it("do not verify when another wallet signed them", async () => {
    const { terms: signed } = await terms();
    const stranger = await testWallet(1);
    const signature = await signSellerTerms(stranger.made, stranger.address, signed);
    expect(await verifySellerTerms(signed, signature)).toBe(false);
  });

  it("do not verify when anything in them was changed", async () => {
    const { seller, terms: signed } = await terms();
    const signature = await signSellerTerms(seller.made, seller.address, signed);
    const changes: Partial<SellerTerms>[] = [
      { claimKey: "cd".repeat(28) },
      { listingId: "pc-other" },
      { pricePerMinute: 1 },
      { maxMinutes: 181 },
      { openFrom: 60 },
      { openTo: 60 },
      { at: signed.at + 1 },
      { name: "Another desk" },
      { name: "" },
      { paused: true },
    ];
    for (const change of changes) {
      expect(await verifySellerTerms({ ...signed, ...change }, signature)).toBe(false);
    }
  });

  it("do not verify with a payout address that is none", async () => {
    const { seller, terms: signed } = await terms();
    const signature = await signSellerTerms(seller.made, seller.address, signed);
    expect(await verifySellerTerms({ ...signed, payout: "not-an-address" }, signature)).toBe(false);
  });
});

describe("a buyer's rating", () => {
  const rating = { stars: 4, tags: ["smooth", "great-games"] as const } as { stars: number; tags: ("smooth" | "great-games" | "laggy")[] };

  it("verifies against the session key that signed it, whatever order the tags are in", () => {
    const signature = signRating(key.secretKey, LOCK, rating);
    expect(verifyRating(key.publicKey, LOCK, rating, signature)).toBe(true);
    expect(verifyRating(key.publicKey, LOCK, { stars: 4, tags: ["great-games", "smooth"] }, signature)).toBe(true);
  });

  it("is not another key's, another session's, or another rating", () => {
    const signature = signRating(key.secretKey, LOCK, rating);
    expect(verifyRating(stranger.publicKey, LOCK, rating, signature)).toBe(false);
    expect(verifyRating(key.publicKey, OTHER_LOCK, rating, signature)).toBe(false);
    expect(verifyRating(key.publicKey, LOCK, { ...rating, stars: 5 }, signature)).toBe(false);
    expect(verifyRating(key.publicKey, LOCK, { stars: 4, tags: ["smooth"] }, signature)).toBe(false);
  });

  it("is whole stars from 1 to 5 with known tags, each once, and no text", () => {
    expect(isRating({ stars: 1, tags: [] })).toBe(true);
    expect(isRating({ stars: 0, tags: [] })).toBe(false);
    expect(isRating({ stars: 6, tags: [] })).toBe(false);
    expect(isRating({ stars: 4.5, tags: [] })).toBe(false);
    expect(isRating({ stars: 4, tags: ["the best seller ever"] })).toBe(false);
    expect(isRating({ stars: 4, tags: ["smooth", "smooth"] })).toBe(false);
    expect(isRating({ stars: 4 })).toBe(false);
  });

  it("can be signed with the buyer's wallet, and only with the buyer's", async () => {
    const buyer = await testWallet(1);
    const other = await testWallet(2);
    const signature = await signRatingWithWallet(buyer.made, buyer.address, LOCK, rating);
    expect(await verifyRatingByWallet(buyer.address, LOCK, rating, signature)).toBe(true);
    expect(await verifyRatingByWallet(other.address, LOCK, rating, signature)).toBe(false);
    expect(await verifyRatingByWallet(buyer.address, LOCK, { ...rating, stars: 1 }, signature)).toBe(false);
    expect(await verifyRatingByWallet("not-an-address", LOCK, rating, signature)).toBe(false);
  });
});
