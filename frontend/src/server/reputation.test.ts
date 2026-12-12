import { generateSessionKey, signRating, type EscrowDatum, type Rating } from "kodesal-off-chain";
import { beforeEach, describe, expect, it } from "vitest";

import type { EscrowOnChain } from "./chain";
import { openDb, type Db } from "./db";
import { ApiError } from "./errors";
import { seedListings } from "./fixtures";
import { walletId } from "./keys";
import { getListing } from "./listings";
import {
  addRating,
  machinesOf,
  ratingOf,
  sellerProfile,
  sellerSummaries,
  sessionsOfWallet,
  uptime,
  type RatingChecks,
} from "./reputation";
import { sessionAnswer } from "./relay";
import { UPTIME_SLOT_MS } from "./sellers";
import { totals } from "./stats";

// Real preprod addresses, since who a wallet is comes from the key inside
// its address: a seller's and a buyer's, each also as the address the same
// payment key has without a staking part.
const SELLER = "addr_test1qqvac68wn9x4ejqj605hq5ldcaera5y95x8p7l584cy6j4l534lvluaqh5xljx3akufsgmfctjn4c6elsxpekhfln42q8ykfpn";
const SELLER_BARE = "addr_test1vqvac68wn9x4ejqj605hq5ldcaera5y95x8p7l584cy6j4cv88j7v";
const SELLER_KEY = "19dc68ee994d5cc812d3e97053edc7723ed085a18e1f7e87ae09a957";
const BUYER = "addr_test1qrx74r972hha4usn5xzlez2e6n6z8wk9uhkl4ytl48equufzfsnqyaa8ahx3yt49xt6vcd5fxcquaph833jwf32n3ffqrjertm";
const BUYER_BARE = "addr_test1vrx74r972hha4usn5xzlez2e6n6z8wk9uhkl4ytl48equug37ccy7";
const OTHER_BUYER = "addr_test1qzp0crc3u2sj0xpcjzfx90f2auflzsq2rqh508255dlz3h44xtejz5d4kmvtfmyn9ey5l2qu57hf94dgydp6dqpwtclqv9nycm";

const NOW = 1_800_000_000_000;
const FEE_BPS = 500;
const hash = (byte: string) => byte.repeat(32);
const key = generateSessionKey();
const stranger = generateSessionKey();

let db: Db;
beforeEach(() => {
  db = openDb(":memory:");
  seedListings(
    db,
    [
      {
        id: "t4",
        title: "T4",
        gpu: "Tesla T4",
        vramGb: 16,
        cpu: "Xeon",
        ramGb: 16,
        os: "Windows",
        city: "Stockholm",
        country: "Sweden",
        games: [],
        pricePerMinute: 200_000,
        maxMinutes: 60,
        online: true,
        description: "",
      },
    ],
    { seller: SELLER, claimKey: "ab".repeat(28) },
  );
  db.prepare("UPDATE listings SET bound_at = ? WHERE id = 't4'").run(NOW - 1_000_000);
});

const event = (lock: string, kind: string, detail: string, at = NOW) =>
  db.prepare("INSERT INTO session_events VALUES (?, ?, ?, ?)").run(lock, kind, detail, at);

/** A session of `minutes` minutes on the T4, registered at `at`. */
function session(lock: string, buyer: string, minutes: number, at = NOW): void {
  db.prepare(
    `INSERT INTO sessions VALUES (?, 0, 't4', ?, ?, 200000, 60, 12000000, ?, 'ended', ?, ?)`,
  ).run(lock, buyer, key.publicKey, at + 90 * 60_000, at, at);
  for (let minute = 1; minute <= minutes; minute++) {
    db.prepare("INSERT INTO receipts VALUES (?, ?, 'sig', ?)").run(lock, minute, at);
  }
  event(lock, "accepted", "", at + 1_000);
}

/** The same, played and then settled by its agent's claim. */
function paidSession(lock: string, buyer: string, minutes: number, claimTx: string, at = NOW): void {
  session(lock, buyer, minutes, at);
  event(lock, "paired", "", at + 40_000);
  event(lock, "claimed", claimTx, at + 600_000);
  event(lock, "settled-by", claimTx, at + 660_000);
}

/** The same, never played, its lock taken back by the buyer after the deadline. */
function refundedSession(lock: string, buyer: string, refundTx: string, at = NOW): void {
  session(lock, buyer, 0, at);
  event(lock, "settled-by", refundTx, at + 100 * 60_000);
}

async function refusal(run: () => unknown): Promise<number> {
  try {
    await run();
  } catch (error) {
    if (error instanceof ApiError) return error.status;
    throw error;
  }
  throw new Error("expected a refusal, but the call went through");
}

const FIVE: Rating = { stars: 5, tags: ["smooth", "great-games"] };
const rate = (lock: string, rating: Rating = FIVE, secretKey = key.secretKey) =>
  addRating(db, lock, { ...rating, signature: signRating(secretKey, lock, rating) }, NOW + 700_000);

describe("who a wallet is", () => {
  it("is the same under its address with and without a staking part", () => {
    expect(walletId(SELLER)).toBe(SELLER_KEY);
    expect(walletId(SELLER_BARE)).toBe(SELLER_KEY);
    expect(walletId(BUYER)).toBe(walletId(BUYER_BARE));
    expect(walletId(BUYER)).not.toBe(SELLER_KEY);
  });

  it("is what a listing names its seller by", () => {
    expect(getListing(db, "t4")?.sellerKey).toBe(SELLER_KEY);
  });
});

describe("a rating", () => {
  it("is kept for a session that settled with the seller paid, signed with its session key", async () => {
    paidSession(hash("a1"), BUYER, 3, hash("c1"));
    expect(sessionAnswer(db, hash("a1"), NOW)).toMatchObject({ rating: null, rateable: true });
    expect(await rate(hash("a1"), { stars: 4, tags: ["great-games", "smooth"] })).toEqual({
      stars: 4,
      tags: ["smooth", "great-games"],
    });
    expect(ratingOf(db, hash("a1"))).toEqual({ stars: 4, tags: ["smooth", "great-games"] });
    expect(sessionAnswer(db, hash("a1"), NOW)).toMatchObject({ rating: { stars: 4 }, rateable: false });
  });

  it("is refused for a session that has not settled", async () => {
    session(hash("a1"), BUYER, 3);
    expect(await refusal(() => rate(hash("a1")))).toBe(409);
    // Claimed by the agent, but the claim is not seen on-chain yet.
    event(hash("a1"), "claimed", hash("c1"));
    expect(await refusal(() => rate(hash("a1")))).toBe(409);
    expect(sessionAnswer(db, hash("a1"), NOW)?.rateable).toBe(false);
    expect(ratingOf(db, hash("a1"))).toBeUndefined();
  });

  it("is refused for a session nothing was paid in: one that ended in a refund", async () => {
    refundedSession(hash("a1"), BUYER, hash("f1"));
    expect(await refusal(() => rate(hash("a1")))).toBe(409);
  });

  it("is refused from a seller who rented their own machine, under any of their addresses", async () => {
    paidSession(hash("a1"), SELLER, 3, hash("c1"));
    paidSession(hash("a2"), SELLER_BARE, 3, hash("c2"));
    expect(await refusal(() => rate(hash("a1")))).toBe(403);
    expect(await refusal(() => rate(hash("a2")))).toBe(403);
    expect(sessionAnswer(db, hash("a2"), NOW)?.rateable).toBe(false);
  });

  it("is refused a second time, and the first one stands", async () => {
    paidSession(hash("a1"), BUYER, 3, hash("c1"));
    await rate(hash("a1"), { stars: 5, tags: [] });
    expect(await refusal(() => rate(hash("a1"), { stars: 1, tags: ["laggy"] }))).toBe(409);
    expect(ratingOf(db, hash("a1"))).toEqual({ stars: 5, tags: [] });
  });

  it("is refused when another key signed it, or when it was signed for other stars", async () => {
    paidSession(hash("a1"), BUYER, 3, hash("c1"));
    expect(await refusal(() => rate(hash("a1"), FIVE, stranger.secretKey))).toBe(403);
    const signature = signRating(key.secretKey, hash("a1"), { stars: 1, tags: [] });
    expect(await refusal(() => addRating(db, hash("a1"), { ...FIVE, signature }, NOW))).toBe(403);
  });

  it("is stars and known tags only: no text, no half stars", async () => {
    paidSession(hash("a1"), BUYER, 3, hash("c1"));
    const bad = [
      { stars: 6, tags: [] },
      { stars: 4.5, tags: [] },
      { stars: 5, tags: ["best seller, rent here"] },
      { stars: 5, tags: [], comment: "text" },
    ];
    expect(await refusal(() => addRating(db, hash("a1"), { ...bad[0], signature: "00" } as never, NOW))).toBe(400);
    expect(await refusal(() => addRating(db, hash("a1"), { ...bad[1], signature: "00" } as never, NOW))).toBe(400);
    expect(await refusal(() => addRating(db, hash("a1"), { ...bad[2], signature: "00" } as never, NOW))).toBe(400);
    // What is not stars or tags is not kept, whatever was sent along.
    const extra = bad[3] as Rating;
    await addRating(db, hash("a1"), { ...extra, signature: signRating(key.secretKey, hash("a1"), extra) }, NOW);
    expect(ratingOf(db, hash("a1"))).toEqual({ stars: 5, tags: [] });
  });

  it("can be signed with the buyer's wallet in place of the session key", async () => {
    paidSession(hash("a1"), BUYER, 3, hash("c1"));
    const asked: string[] = [];
    const checks: RatingChecks = {
      byWallet: async (buyer, _lock, _rating, signature) => (asked.push(buyer), signature.key === "the buyer's"),
    };
    const forged = { ...FIVE, signature: { key: "a stranger's", signature: "s" } };
    expect(await refusal(() => addRating(db, hash("a1"), forged, NOW, checks))).toBe(403);
    await addRating(db, hash("a1"), { ...FIVE, signature: { key: "the buyer's", signature: "s" } }, NOW, checks);
    expect(asked).toEqual([BUYER, BUYER]);
    expect(ratingOf(db, hash("a1"))?.stars).toBe(5);
  });

  it("is refused for a session nobody registered", async () => {
    expect(await refusal(() => rate(hash("a9")))).toBe(404);
  });
});

describe("a seller's record", () => {
  beforeEach(async () => {
    paidSession(hash("a1"), BUYER, 3, hash("c1"), NOW);
    paidSession(hash("a2"), BUYER_BARE, 5, hash("c2"), NOW + 10_000);
    paidSession(hash("a3"), OTHER_BUYER, 10, hash("c3"), NOW + 20_000);
    refundedSession(hash("a4"), OTHER_BUYER, hash("f4"), NOW + 30_000);
    // The seller's own rentals, one paid and one refunded.
    paidSession(hash("b1"), SELLER, 30, hash("d1"), NOW + 40_000);
    refundedSession(hash("b2"), SELLER_BARE, hash("d2"), NOW + 50_000);
    await rate(hash("a1"), { stars: 5, tags: ["smooth"] });
    await rate(hash("a3"), { stars: 4, tags: ["smooth", "laggy"] });
  });

  it("counts paid sessions, minutes and distinct players, without the seller's own rentals", () => {
    const profile = sellerProfile(db, SELLER_KEY, FEE_BPS, NOW + 800_000)!;
    expect(profile.claims.map((claim) => claim.claimTx)).toEqual([hash("c3"), hash("c2"), hash("c1")]);
    expect(profile.minutes).toBe(18);
    // Two addresses of one wallet are one player.
    expect(profile.players).toBe(2);
    expect(profile.since).toBe(NOW - 1_000_000);
    expect(profile.machines.map((machine) => machine.id)).toEqual(["t4"]);
    expect(totals(db)).toEqual({ sessions: 3, minutes: 18 });
  });

  it("names the transaction behind every session it counts", () => {
    const profile = sellerProfile(db, SELLER_KEY, FEE_BPS, NOW + 800_000)!;
    expect(profile.claims[2]).toMatchObject({ lockTxHash: hash("a1"), claimTx: hash("c1"), minutes: 3, lovelace: 570_000 });
    expect(profile.refunds).toEqual([
      { lockTxHash: hash("a4"), refundTx: hash("f4"), at: NOW + 30_000 + 100 * 60_000 },
    ]);
  });

  it("averages the ratings and counts their tags", () => {
    const { summary, rating, ratings } = sellerProfile(db, SELLER_KEY, FEE_BPS, NOW + 800_000)!;
    expect(rating).toBe(4.5);
    expect(ratings).toBe(2);
    expect(summary.tags).toEqual([
      { tag: "smooth", count: 2 },
      { tag: "laggy", count: 1 },
    ]);
  });

  it("measures the wait from lock to stream over sessions that got a stream", () => {
    expect(sellerProfile(db, SELLER_KEY, FEE_BPS, NOW + 800_000)!.lockToStreamMs).toBe(40_000);
  });

  it("is the same under the id of either address, and nobody's for a wallet with no machine", () => {
    expect(sellerProfile(db, walletId(SELLER_BARE), FEE_BPS, NOW)?.id).toBe(SELLER_KEY);
    expect(sellerProfile(db, walletId(BUYER), FEE_BPS, NOW)).toBeUndefined();
  });

  it("is told in one line for a machine's card", () => {
    const listing = getListing(db, "t4")!;
    expect(sellerSummaries(db, [listing]).get(SELLER_KEY)).toEqual({
      id: SELLER_KEY,
      rating: 4.5,
      ratings: 2,
      players: 2,
      since: NOW - 1_000_000,
    });
  });

  it("gives the seller their machines with what each claim paid them, their own rentals left out", () => {
    const [machine, ...rest] = machinesOf(db, SELLER_BARE, FEE_BPS, NOW);
    expect(rest).toEqual([]);
    expect(machine!.listing.id).toBe("t4");
    expect(machine!.claims.map((claim) => [claim.claimTx, claim.lovelace])).toEqual([
      [hash("c3"), 1_900_000],
      [hash("c2"), 950_000],
      [hash("c1"), 570_000],
    ]);
    expect(machine!.earned).toBe(3_420_000);
    expect(machinesOf(db, BUYER, FEE_BPS, NOW)).toEqual([]);
  });
});

describe("a seller with no sessions yet", () => {
  it("has no rating, no players and no uptime on record", () => {
    const profile = sellerProfile(db, SELLER_KEY, FEE_BPS, NOW)!;
    expect(profile).toMatchObject({ rating: null, ratings: 0, players: 0, uptime: null, lockToStreamMs: null });
    expect(profile.claims).toEqual([]);
  });
});

describe("uptime", () => {
  const beat = (at: number) =>
    db.prepare("INSERT OR IGNORE INTO uptime VALUES ('t4', ?)").run(Math.floor(at / UPTIME_SLOT_MS));

  it("is the share of five-minute spans with a heartbeat, measured from the first one on record", () => {
    const start = Math.floor(NOW / UPTIME_SLOT_MS) * UPTIME_SLOT_MS;
    // Heard from in the first twelve spans of twenty-four.
    for (let slot = 0; slot < 12; slot++) {
      beat(start + slot * UPTIME_SLOT_MS);
      beat(start + slot * UPTIME_SLOT_MS + 30_000);
    }
    expect(uptime(db, ["t4"], start + 23 * UPTIME_SLOT_MS + 1)).toEqual({ share: 0.5, since: start });
  });

  it("is unknown until there is an hour on record", () => {
    const start = Math.floor(NOW / UPTIME_SLOT_MS) * UPTIME_SLOT_MS;
    beat(start);
    beat(start + UPTIME_SLOT_MS);
    expect(uptime(db, ["t4"], start + 10 * UPTIME_SLOT_MS)).toBeNull();
    expect(uptime(db, ["t4"], start + 11 * UPTIME_SLOT_MS)).toEqual({ share: 2 / 12, since: start });
  });

  it("looks back seven days at most", () => {
    const start = Math.floor(NOW / UPTIME_SLOT_MS) * UPTIME_SLOT_MS;
    const week = 7 * 24 * 60 * 60_000;
    beat(start);
    const later = start + 2 * week;
    beat(later);
    const measured = uptime(db, ["t4"], later)!;
    expect(measured.since).toBe(later - week + UPTIME_SLOT_MS);
    expect(measured.share).toBeCloseTo(1 / 2016);
  });

  it("is unknown for a machine never heard from", () => {
    expect(uptime(db, ["t4"], NOW)).toBeNull();
  });
});

describe("the sessions of a wallet", () => {
  const datum = (buyer: string, listingId = "t4"): EscrowDatum => ({
    buyer,
    seller: SELLER,
    sessionVk: key.publicKey,
    claimKey: "ab".repeat(28),
    pricePerMinute: 200_000n,
    maxMinutes: 60,
    deadline: NOW + 90 * 60_000,
    listingId,
  });
  const escrow = (lockTxHash: string, buyer: string, listingId?: string): EscrowOnChain & { lockTxHash: string } => ({
    lockTxHash,
    outputIndex: 0,
    lovelace: 12_000_000n,
    datum: datum(buyer, listingId),
  });

  it("are those on record whose escrow names it as buyer, under any of its addresses", () => {
    paidSession(hash("a1"), BUYER, 3, hash("c1"), NOW);
    session(hash("a2"), BUYER_BARE, 1, NOW + 10_000);
    session(hash("a3"), OTHER_BUYER, 1, NOW + 20_000);
    const found = sessionsOfWallet(db, BUYER, []);
    expect(found.map((row) => row.lockTxHash)).toEqual([hash("a2"), hash("a1")]);
    expect(found[1]).toMatchObject({ title: "Tesla T4 · Stockholm", escrow: null, session: { settledBy: hash("c1") } });
  });

  it("include its escrows on-chain that were never registered here", () => {
    const found = sessionsOfWallet(db, BUYER_BARE, [escrow(hash("e1"), BUYER), escrow(hash("e2"), OTHER_BUYER)]);
    expect(found).toEqual([
      {
        lockTxHash: hash("e1"),
        listingId: "t4",
        title: "Tesla T4 · Stockholm",
        session: null,
        escrow: { lovelace: 12_000_000, pricePerMinute: 200_000, maxMinutes: 60, deadline: NOW + 90 * 60_000 },
      },
    ]);
  });

  it("name a lock once when it is both on record and on-chain", () => {
    session(hash("a1"), BUYER, 2);
    const found = sessionsOfWallet(db, BUYER, [escrow(hash("a1"), BUYER)]);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ session: { minutes: 2 }, escrow: { lovelace: 12_000_000 } });
  });

  it("are the ones on record alone when the chain could not be read", () => {
    session(hash("a1"), BUYER, 2);
    expect(sessionsOfWallet(db, BUYER, undefined)).toMatchObject([{ lockTxHash: hash("a1"), escrow: null }]);
  });

  it("keep an escrow for a machine that is no longer listed, without a name", () => {
    expect(sessionsOfWallet(db, BUYER, [escrow(hash("e1"), BUYER, "gone")])[0]).toMatchObject({
      listingId: "gone",
      title: null,
    });
  });
});
