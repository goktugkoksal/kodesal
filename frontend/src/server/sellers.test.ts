import { listingNoteMessage, sellerTermsMessage, type ListingNote } from "kodesal-off-chain";
import { beforeEach, describe, expect, it } from "vitest";

import { openDb, type Db } from "./db";
import { ApiError } from "./errors";
import { getListing, listListings } from "./listings";
import {
  describeListing,
  heartbeat,
  ONBOARD_TTL_MS,
  setTerms,
  sha256,
  type Checks,
  type Signed,
  type TermsRequest,
} from "./sellers";

const NOW = 1_800_000_000_000;
const AGENT = "ab".repeat(28);
const OTHER_AGENT = "cd".repeat(28);
const SELLER = "ee".repeat(28);
const STRANGER = "ff".repeat(28);
const TOKEN = "the-secret-of-the-onboarding-link";
const ID = "pc-abababababab";

// Stand-ins for the cryptography: an address is "addr_" + its key hash, and
// a signature is the signed text itself next to the key hash that "signed".
const address = (keyHash: string) => `addr_${keyHash}`;
const checks: Checks = {
  signer: async (note, signature) => (signature.signature === listingNoteMessage(note) ? signature.key : undefined),
  keyOf: (of) => {
    if (!of.startsWith("addr_")) throw new Error("not an address");
    return of.slice(5);
  },
  verifyTerms: async (terms, signature) =>
    signature.signature === sellerTermsMessage(terms) && address(signature.key) === terms.payout,
};

const machine = {
  agentAddress: address(AGENT),
  gpu: "NVIDIA Tesla T4",
  vramGb: 15,
  cpu: "Intel Xeon Platinum 8259CL, 4 threads",
  ramGb: 16,
  os: "Microsoft Windows Server 2022 Datacenter",
  city: "Stockholm",
  country: "Sweden",
  games: [
    { appId: 730, name: "Counter-Strike 2" },
    { appId: 252950, name: "Rocket League" },
  ],
  onboardHash: sha256(TOKEN),
};

const note = (kind: ListingNote["kind"], detail: unknown, at = NOW, key = AGENT): Signed => {
  const text = JSON.stringify(detail);
  return { at, detail: text, signature: { key, signature: listingNoteMessage({ kind, at, detail: text }) } };
};

const terms = (over: Partial<TermsRequest> = {}, key = SELLER, claimKey = AGENT): TermsRequest => {
  const request = {
    payout: address(SELLER),
    pricePerMinute: 200_000,
    maxMinutes: 180,
    openFrom: 0,
    openTo: 0,
    name: "",
    paused: false,
    at: NOW + 1_000,
    ...over,
  };
  return {
    ...request,
    signature: over.signature ?? { key, signature: sellerTermsMessage({ ...request, claimKey, listingId: ID }) },
  };
};

async function refusal(run: () => unknown): Promise<number> {
  try {
    await run();
  } catch (error) {
    if (error instanceof ApiError) return error.status;
    throw error;
  }
  throw new Error("expected a refusal, but the call went through");
}

let db: Db;
beforeEach(() => {
  db = openDb(":memory:");
});
const described = () => describeListing(db, note("describe", machine), NOW, checks);
const bound = async () => {
  await described();
  await setTerms(db, ID, terms({ token: TOKEN }), NOW + 1_000, checks);
};

describe("an agent's description of its machine", () => {
  it("makes the listing of its key, with what it detected and no seller", async () => {
    expect(await described()).toEqual({ id: ID, seller: null, token: null, paused: false });
    expect(getListing(db, ID, NOW)).toMatchObject({
      id: ID,
      title: "NVIDIA Tesla T4",
      name: "",
      gpu: "NVIDIA Tesla T4",
      vramGb: 15,
      ramGb: 16,
      city: "Stockholm",
      country: "Sweden",
      games: ["Counter-Strike 2", "Rocket League"],
      steam: machine.games,
      claimKey: AGENT,
      agentAddress: address(AGENT),
      seller: null,
    });
  });

  it("offers its desktop unless the agent says Steam is all it offers", async () => {
    await described();
    expect(getListing(db, ID, NOW)?.steamOnly).toBe(false);
    await describeListing(db, note("describe", { ...machine, steamOnly: true }, NOW + 5), NOW + 5, checks);
    expect(getListing(db, ID, NOW)?.steamOnly).toBe(true);
    await describeListing(db, note("describe", { ...machine, steamOnly: false }, NOW + 9), NOW + 9, checks);
    expect(getListing(db, ID, NOW)?.steamOnly).toBe(false);
    await expect(describeListing(db, note("describe", { ...machine, steamOnly: "yes" }, NOW + 12), NOW + 12, checks)).rejects.toThrow();
  });

  it("is not on offer before a seller is bound", async () => {
    await described();
    expect(listListings(db, {}, NOW)).toEqual([]);
  });

  it("updates the same listing the next time", async () => {
    await described();
    await describeListing(db, note("describe", { ...machine, gpu: "NVIDIA RTX 4090", games: [] }, NOW + 5), NOW + 5, checks);
    expect(getListing(db, ID, NOW)).toMatchObject({ gpu: "NVIDIA RTX 4090", games: [] });
    expect(db.prepare("SELECT COUNT(*) AS n FROM listings").get()).toEqual({ n: 1 });
  });

  it("is refused when it is not signed by the key it is signed as", async () => {
    const forged = note("describe", machine);
    forged.signature.signature = listingNoteMessage({ kind: "describe", at: NOW, detail: "{}" });
    expect(await refusal(() => describeListing(db, forged, NOW, checks))).toBe(403);
  });

  it("is refused when signed as a heartbeat", async () => {
    const heartbeatSigned = { ...note("heartbeat", machine) };
    expect(await refusal(() => describeListing(db, heartbeatSigned, NOW, checks))).toBe(403);
  });

  it("cannot name another agent's address as its own", async () => {
    const request = note("describe", { ...machine, agentAddress: address(OTHER_AGENT) });
    expect(await refusal(() => describeListing(db, request, NOW, checks))).toBe(422);
    const nonsense = note("describe", { ...machine, agentAddress: "somewhere" });
    expect(await refusal(() => describeListing(db, nonsense, NOW, checks))).toBe(422);
  });

  it("cannot overwrite the listing of another agent", async () => {
    await described();
    const other = { ...machine, agentAddress: address(OTHER_AGENT), gpu: "NVIDIA RTX 4090" };
    const made = await describeListing(db, note("describe", other, NOW, OTHER_AGENT), NOW, checks);
    expect(made.id).toBe("pc-cdcdcdcdcdcd");
    expect(getListing(db, ID, NOW)?.gpu).toBe("NVIDIA Tesla T4");
  });

  it("is refused when its time is far from the server's clock", async () => {
    expect(await refusal(() => describeListing(db, note("describe", machine, NOW - 301_000), NOW, checks))).toBe(422);
  });

  it("is refused when an older one is sent again", async () => {
    await describeListing(db, note("describe", machine, NOW + 10), NOW + 10, checks);
    expect(await refusal(() => describeListing(db, note("describe", machine, NOW), NOW + 20, checks))).toBe(409);
  });

  it.each([
    ["no GPU", { ...machine, gpu: "" }],
    ["memory that is no number", { ...machine, ramGb: "16" }],
    ["a game without a name", { ...machine, games: [{ appId: 730 }] }],
    ["a malformed onboarding hash", { ...machine, onboardHash: "abc" }],
  ])("is refused with %s", async (_what, detail) => {
    expect(await refusal(() => describeListing(db, note("describe", detail), NOW, checks))).toBe(400);
  });
});

describe("a heartbeat", () => {
  it("makes the listing online, and for 90 seconds only", async () => {
    await bound();
    await heartbeat(db, note("heartbeat", { lovelace: 12_000_000 }, NOW + 60_000), NOW + 60_000, checks);
    expect(getListing(db, ID, NOW + 60_000)?.online).toBe(true);
    expect(getListing(db, ID, NOW + 60_000 + 89_999)?.online).toBe(true);
    expect(getListing(db, ID, NOW + 60_000 + 90_000)?.online).toBe(false);
    expect(listListings(db, {}, NOW + 60_000 + 90_000)[0]).toMatchObject({ id: ID, online: false });
  });

  it("counts from when the server received it, not from the time the agent wrote", async () => {
    await bound();
    await heartbeat(db, note("heartbeat", { lovelace: null }, NOW + 200_000), NOW + 10_000, checks);
    expect(getListing(db, ID, NOW + 99_999)?.online).toBe(true);
    expect(getListing(db, ID, NOW + 100_000)?.online).toBe(false);
  });

  it("from another key does not make the listing online", async () => {
    await bound();
    const spoofed = note("heartbeat", { lovelace: 1 }, NOW + 200_000, OTHER_AGENT);
    expect(await refusal(() => heartbeat(db, spoofed, NOW + 200_000, checks))).toBe(404);
    expect(getListing(db, ID, NOW + 200_000)?.online).toBe(false);
  });

  it("with a signature that is not over it is refused", async () => {
    await bound();
    const forged = note("heartbeat", { lovelace: 1 }, NOW + 200_000);
    forged.at += 1;
    expect(await refusal(() => heartbeat(db, forged, NOW + 200_000, checks))).toBe(403);
    expect(getListing(db, ID, NOW + 200_000)?.online).toBe(false);
  });

  it("says whether the machine is still starting up, which holds until the next heartbeat", async () => {
    await bound();
    await heartbeat(db, note("heartbeat", { lovelace: null, state: "starting" }, NOW + 5_000), NOW + 5_000, checks);
    expect(getListing(db, ID, NOW + 5_000)).toMatchObject({ online: true, starting: true });
    await heartbeat(db, note("heartbeat", { lovelace: null }, NOW + 35_000), NOW + 35_000, checks);
    expect(getListing(db, ID, NOW + 35_000)).toMatchObject({ online: true, starting: false });
    const odd = note("heartbeat", { lovelace: null, state: "ready to go" }, NOW + 65_000);
    expect(await refusal(() => heartbeat(db, odd, NOW + 65_000, checks))).toBe(400);
  });

  it("that was sent before does not count again", async () => {
    await bound();
    const beat = note("heartbeat", { lovelace: null }, NOW + 5_000);
    await heartbeat(db, beat, NOW + 5_000, checks);
    expect(await refusal(() => heartbeat(db, beat, NOW + 200_000, checks))).toBe(409);
    expect(getListing(db, ID, NOW + 200_000)?.online).toBe(false);
  });

  it("carries the agent's balance, which shows as low under what a claim and its collateral need (7 ADA)", async () => {
    await bound();
    await heartbeat(db, note("heartbeat", { lovelace: 7_000_000 }, NOW + 1), NOW + 1, checks);
    expect(getListing(db, ID, NOW)).toMatchObject({ agentLovelace: 7_000_000, lowBalance: false });
    await heartbeat(db, note("heartbeat", { lovelace: 6_999_999 }, NOW + 2), NOW + 2, checks);
    expect(getListing(db, ID, NOW)).toMatchObject({ agentLovelace: 6_999_999, lowBalance: true });
    await heartbeat(db, note("heartbeat", { lovelace: null }, NOW + 3), NOW + 3, checks);
    expect(getListing(db, ID, NOW)?.agentLovelace).toBe(6_999_999);
  });

  it("tells the agent who its seller is, with the secret they were bound with", async () => {
    await described();
    expect(await heartbeat(db, note("heartbeat", { lovelace: null }, NOW + 1), NOW + 1, checks)).toEqual({
      id: ID,
      seller: null,
      token: null,
      paused: false,
    });
    await setTerms(db, ID, terms({ token: TOKEN }), NOW + 1_000, checks);
    expect(await heartbeat(db, note("heartbeat", { lovelace: null }, NOW + 2), NOW + 2, checks)).toEqual({
      id: ID,
      seller: address(SELLER),
      token: TOKEN,
      paused: false,
    });
  });
});

describe("a seller's terms", () => {
  it("bind the signing wallet to the listing when they come with the onboarding secret", async () => {
    await bound();
    expect(getListing(db, ID, NOW)).toMatchObject({ seller: address(SELLER), pricePerMinute: 200_000, maxMinutes: 180 });
    expect(listListings(db, {}, NOW).map((listing) => listing.id)).toEqual([ID]);
  });

  it("bind nobody without the secret, or with a wrong one", async () => {
    await described();
    expect(await refusal(() => setTerms(db, ID, terms(), NOW + 1_000, checks))).toBe(403);
    expect(await refusal(() => setTerms(db, ID, terms({ token: "a guess" }), NOW + 1_000, checks))).toBe(403);
    expect(getListing(db, ID, NOW)?.seller).toBeNull();
  });

  it("bind nobody when the agent announced no secret", async () => {
    await describeListing(db, note("describe", { ...machine, onboardHash: undefined }), NOW, checks);
    expect(await refusal(() => setTerms(db, ID, terms({ token: TOKEN }), NOW + 1_000, checks))).toBe(403);
  });

  it("use the secret up: nobody else becomes the seller with it afterwards", async () => {
    await bound();
    const theirs = terms({ payout: address(STRANGER), token: TOKEN, at: NOW + 2_000 }, STRANGER);
    expect(await refusal(() => setTerms(db, ID, theirs, NOW + 2_000, checks))).toBe(403);
    expect(getListing(db, ID, NOW)?.seller).toBe(address(SELLER));
  });

  it("bind nobody with a secret announced more than a day ago, however often it was repeated", async () => {
    await described();
    const late = NOW + ONBOARD_TTL_MS + 60_000;
    // The agent says the same hash again on the way: the day does not start over.
    await describeListing(db, note("describe", machine, late - 120_000), late - 120_000, checks);
    expect(await refusal(() => setTerms(db, ID, terms({ token: TOKEN, at: late }), late, checks))).toBe(403);
    expect(getListing(db, ID, late)?.seller).toBeNull();
  });

  it("bind with the last minute of the day, and with a new secret after the old one ran out", async () => {
    await described();
    const late = NOW + ONBOARD_TTL_MS + 60_000;
    const fresh = { ...machine, onboardHash: sha256("a new secret") };
    await describeListing(db, note("describe", fresh, late), late, checks);
    expect(await refusal(() => setTerms(db, ID, terms({ token: TOKEN, at: late + 1 }), late + 1, checks))).toBe(403);
    await setTerms(db, ID, terms({ token: "a new secret", at: late + 2 }), late + 2, checks);
    expect(getListing(db, ID, late)?.seller).toBe(address(SELLER));
  });

  it("bind nobody with a secret from before links had an age", async () => {
    await described();
    db.prepare("UPDATE listings SET onboard_at = NULL").run();
    expect(await refusal(() => setTerms(db, ID, terms({ token: TOKEN }), NOW + 1_000, checks))).toBe(403);
    // The agent's next description gives the link its day.
    await describeListing(db, note("describe", machine, NOW + 2_000), NOW + 2_000, checks);
    await setTerms(db, ID, terms({ token: TOKEN, at: NOW + 3_000 }), NOW + 3_000, checks);
    expect(getListing(db, ID, NOW)?.seller).toBe(address(SELLER));
  });

  it("cannot be bound again by a later description with a new secret", async () => {
    await bound();
    const again = { ...machine, onboardHash: sha256("another secret") };
    await describeListing(db, note("describe", again, NOW + 5_000), NOW + 5_000, checks);
    const theirs = terms({ payout: address(STRANGER), token: "another secret", at: NOW + 6_000 }, STRANGER);
    expect(await refusal(() => setTerms(db, ID, theirs, NOW + 6_000, checks))).toBe(403);
  });

  it("change the price and hours when the seller signs again", async () => {
    await bound();
    const change = terms({ pricePerMinute: 350_000, maxMinutes: 60, openFrom: 600, openTo: 1320, at: NOW + 5_000 });
    await setTerms(db, ID, change, NOW + 5_000, checks);
    expect(getListing(db, ID, NOW)).toMatchObject({
      pricePerMinute: 350_000,
      maxMinutes: 60,
      openFrom: 600,
      openTo: 1320,
      seller: address(SELLER),
    });
  });

  it("are refused when signed by a wallet that is not the seller's", async () => {
    await bound();
    const theirs = terms({ payout: address(STRANGER), pricePerMinute: 10_000, at: NOW + 5_000 }, STRANGER);
    expect(await refusal(() => setTerms(db, ID, theirs, NOW + 5_000, checks))).toBe(403);
    const posing = terms({ pricePerMinute: 10_000, at: NOW + 5_000 }, STRANGER);
    expect(await refusal(() => setTerms(db, ID, posing, NOW + 5_000, checks))).toBe(403);
    expect(getListing(db, ID, NOW)?.pricePerMinute).toBe(200_000);
  });

  it("are refused when the signature is over other terms, or for another agent's listing", async () => {
    await bound();
    const signed = terms({ at: NOW + 5_000 });
    expect(await refusal(() => setTerms(db, ID, { ...signed, pricePerMinute: 10_000 }, NOW + 5_000, checks))).toBe(403);
    const elsewhere = terms({ at: NOW + 5_000 }, SELLER, OTHER_AGENT);
    expect(await refusal(() => setTerms(db, ID, elsewhere, NOW + 5_000, checks))).toBe(403);
    expect(getListing(db, ID, NOW)?.pricePerMinute).toBe(200_000);
  });

  it("are refused when sent a second time, or older than the ones in force", async () => {
    await bound();
    await setTerms(db, ID, terms({ pricePerMinute: 350_000, at: NOW + 5_000 }), NOW + 5_000, checks);
    expect(await refusal(() => setTerms(db, ID, terms({ at: NOW + 4_000 }), NOW + 6_000, checks))).toBe(409);
    expect(getListing(db, ID, NOW)?.pricePerMinute).toBe(350_000);
  });

  it("are refused when signed long ago", async () => {
    await bound();
    expect(await refusal(() => setTerms(db, ID, terms({ at: NOW + 5_000 }), NOW + 400_000, checks))).toBe(422);
  });

  it("name the machine, and the name is what it is called from then on", async () => {
    await bound();
    expect(getListing(db, ID, NOW)).toMatchObject({ title: "NVIDIA Tesla T4", name: "" });
    await setTerms(db, ID, terms({ name: "Corner desk", at: NOW + 5_000 }), NOW + 5_000, checks);
    expect(getListing(db, ID, NOW)).toMatchObject({ title: "Corner desk", name: "Corner desk" });
    // A later description by the agent does not take the seller's name away.
    await describeListing(db, note("describe", machine, NOW + 6_000), NOW + 6_000, checks);
    expect(getListing(db, ID, NOW)).toMatchObject({ title: "Corner desk" });
    // Signed again without one, it is the graphics card's name again.
    await setTerms(db, ID, terms({ at: NOW + 7_000 }), NOW + 7_000, checks);
    expect(getListing(db, ID, NOW)).toMatchObject({ title: "NVIDIA Tesla T4", name: "" });
  });

  it("are refused when the name is not the one that was signed", async () => {
    await bound();
    const signed = terms({ name: "Corner desk", at: NOW + 5_000 });
    expect(await refusal(() => setTerms(db, ID, { ...signed, name: "Free ADA here" }, NOW + 5_000, checks))).toBe(403);
    expect(await refusal(() => setTerms(db, ID, { ...signed, name: undefined }, NOW + 5_000, checks))).toBe(403);
    expect(getListing(db, ID, NOW)).toMatchObject({ name: "" });
  });

  it.each([
    ["a name longer than 40 characters", { name: "x".repeat(41) }],
    ["a name of more than one line", { name: "Corner\ndesk" }],
    ["a name that is no text", { name: 7 as never }],
    ["a price of nothing", { pricePerMinute: 0 }],
    ["a price that is no whole number", { pricePerMinute: 1000.5 }],
    ["a rental longer than a day", { maxMinutes: 1441 }],
    ["hours outside the day", { openTo: 1440 }],
  ])("are refused with %s", async (_what, over) => {
    await described();
    expect(await refusal(() => setTerms(db, ID, terms({ ...over, token: TOKEN }), NOW + 1_000, checks))).toBe(400);
  });

  it("are refused for a listing that does not exist", async () => {
    expect(await refusal(() => setTerms(db, "pc-nope", terms({ token: TOKEN }), NOW + 1_000, checks))).toBe(404);
  });

  it("never show the onboarding secret or its hash to the public", async () => {
    await described();
    const before = JSON.stringify([getListing(db, ID, NOW), listListings(db, {}, NOW)]);
    expect(before).not.toContain(sha256(TOKEN));
    await setTerms(db, ID, terms({ token: TOKEN }), NOW + 1_000, checks);
    const after = JSON.stringify([getListing(db, ID, NOW), listListings(db, {}, NOW)]);
    expect(after).not.toContain(TOKEN);
    expect(after).not.toContain(sha256(TOKEN));
  });
});

describe("pausing a machine", () => {
  const listed = async () => {
    await describeListing(db, note("describe", machine), NOW, checks);
    await setTerms(db, ID, terms({ token: TOKEN }), NOW, checks);
    await heartbeat(db, note("heartbeat", { lovelace: 20_000_000 }, NOW + 2_000), NOW + 2_000, checks);
  };

  it("is the seller's to do, signed like any change of terms, and shows on the listing", async () => {
    await listed();
    expect(getListing(db, ID, NOW + 3_000)).toMatchObject({ paused: false, online: true });
    await setTerms(db, ID, terms({ paused: true, at: NOW + 4_000 }), NOW + 4_000, checks);
    expect(getListing(db, ID, NOW + 5_000)).toMatchObject({ paused: true, online: true });
    await setTerms(db, ID, terms({ paused: false, at: NOW + 6_000 }), NOW + 6_000, checks);
    expect(getListing(db, ID, NOW + 7_000)?.paused).toBe(false);
  });

  it("is refused from another wallet, also one that signs as itself", async () => {
    await listed();
    const theirs = terms({ paused: true, at: NOW + 4_000, payout: address(STRANGER) }, STRANGER);
    expect(await refusal(() => setTerms(db, ID, theirs, NOW + 4_000, checks))).toBe(403);
    // The seller's address with a stranger's signature.
    const forged = terms({ paused: true, at: NOW + 4_000 }, STRANGER);
    expect(await refusal(() => setTerms(db, ID, forged, NOW + 4_000, checks))).toBe(403);
    expect(getListing(db, ID, NOW + 5_000)?.paused).toBe(false);
  });

  it("is not undone by sending the earlier, unpaused terms again", async () => {
    await listed();
    const available = terms({ at: NOW + 3_000 });
    await setTerms(db, ID, available, NOW + 3_000, checks);
    await setTerms(db, ID, terms({ paused: true, at: NOW + 4_000 }), NOW + 4_000, checks);
    expect(await refusal(() => setTerms(db, ID, available, NOW + 5_000, checks))).toBe(409);
    expect(getListing(db, ID, NOW + 5_000)?.paused).toBe(true);
  });

  it("is refused when the signature is over the unpaused terms", async () => {
    await listed();
    const signed = terms({ at: NOW + 4_000 });
    expect(await refusal(() => setTerms(db, ID, { ...signed, paused: true }, NOW + 4_000, checks))).toBe(403);
  });

  it("is told to the agent with its next heartbeat, and the agent stays online", async () => {
    await listed();
    await setTerms(db, ID, terms({ paused: true, at: NOW + 4_000 }), NOW + 4_000, checks);
    const told = await heartbeat(db, note("heartbeat", { lovelace: 20_000_000 }, NOW + 30_000), NOW + 30_000, checks);
    expect(told.paused).toBe(true);
    expect(getListing(db, ID, NOW + 31_000)).toMatchObject({ online: true, paused: true });
  });
});
