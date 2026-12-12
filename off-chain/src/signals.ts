import { ed25519 } from "@noble/curves/ed25519";
import { checkSignature, deserializeAddress } from "@meshsdk/core";
import { getPublicKeyFromCoseKey } from "@meshsdk/core-cst";
import { blake2b } from "@noble/hashes/blake2b";

// Everything other than receipts that the buyer's browser and the seller's
// agent tell each other through the backend. The backend only carries these
// messages, so each one is signed by the party it comes from:
//
//   the buyer   signs the Moonlight pairing PIN, the size of their screen,
//               the game they picked, the request for the invite to play in
//               the browser and the end of the session with the session key,
//               the same key that signs receipts;
//               and, once it has settled, their rating of it;
//   the agent   signs what it reports about a session with its claim key,
//               the key the escrow datum names (CIP-8 message signing).
//
// A signal is signed as text that starts with "cafe/", a receipt as CBOR that
// starts with byte 0xd8, so neither can be passed off as the other.

const HEX = /^([0-9a-f]{2})*$/i;
const TX_HASH = /^[0-9a-f]{64}$/;
const PIN = /^[0-9]{4}$/;

const hexToBytes = (hex: string): Uint8Array => {
  if (!HEX.test(hex)) throw new Error("Not a hex string");
  return Uint8Array.from(hex.match(/../g) ?? [], (byte) => Number.parseInt(byte, 16));
};

const bytesToHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

const text = (message: string) => new TextEncoder().encode(message);

/**
 * The hash a Cardano address carries of a payment key: blake2b-224. Computed
 * here and not with the SDK's key class, whose hashing waits on a WebAssembly
 * module: called before that has loaded, as the first request to a freshly
 * started server does, it throws, and a good signature would be refused.
 */
const keyHashOf = (publicKey: Uint8Array): string =>
  bytesToHex(blake2b(new Uint8Array(publicKey), { dkLen: 28 }));

function lock(lockTxHash: string): string {
  if (!TX_HASH.test(lockTxHash)) {
    throw new Error("The lock transaction hash must be 32 bytes in lowercase hex");
  }
  return lockTxHash;
}

function pinMessage(lockTxHash: string, pin: string): Uint8Array {
  if (!PIN.test(pin)) throw new Error("A pairing PIN is four digits");
  return text(`cafe/pin/${lock(lockTxHash)}/${pin}`);
}

/**
 * The buyer's screen: its size in CSS pixels (what the browser calls
 * screen.width and screen.height), the longer side first; how often it
 * refreshes; and `scale`, the device pixel ratio in percent (200 on a Retina
 * display). The machine's display is put in the nearest mode it has for the
 * session. Size times scale is the size in device pixels, which on a Mac is
 * the size macOS draws at, not the panel's, so it is not what a display is
 * sized by.
 */
export type Screen = { width: number; height: number; hz: number; scale: number };

/** Whether `screen` is one a browser can have measured: whole numbers within plain limits. */
export function isScreen(screen: unknown): screen is Screen {
  if (typeof screen !== "object" || screen === null) return false;
  const { width, height, hz, scale } = screen as Partial<Screen>;
  const within = (value: unknown, least: number, most: number) =>
    typeof value === "number" && Number.isInteger(value) && value >= least && value <= most;
  return within(width, 320, 8192) && within(height, 200, 8192) && within(hz, 24, 480) && within(scale, 25, 800);
}

function screenMessage(lockTxHash: string, screen: Screen): Uint8Array {
  if (!isScreen(screen)) throw new Error("A screen is { width, height, hz, scale } in whole numbers");
  return text(`cafe/screen/${lock(lockTxHash)}/${screen.width}x${screen.height}@${screen.hz}*${screen.scale}`);
}

/** Whether `appId` can be a Steam app id: a whole number that fits 32 bits. */
export function isAppId(appId: unknown): appId is number {
  return typeof appId === "number" && Number.isInteger(appId) && appId >= 1 && appId <= 0xffff_ffff;
}

function gameMessage(lockTxHash: string, appId: number): Uint8Array {
  if (!isAppId(appId)) throw new Error("A game is told by its Steam app id, a whole number");
  return text(`cafe/game/${lock(lockTxHash)}/${appId}`);
}

const endMessage = (lockTxHash: string) => text(`cafe/end/${lock(lockTxHash)}`);

function inviteMessage(lockTxHash: string, at: number): Uint8Array {
  if (!Number.isSafeInteger(at) || at < 0) {
    throw new Error("The time of a request is a whole number of milliseconds");
  }
  return text(`cafe/invite/${lock(lockTxHash)}/${at}`);
}

function verify(publicKey: string, message: () => Uint8Array, signature: string): boolean {
  try {
    if (publicKey.length !== 64 || signature.length !== 128) return false;
    return ed25519.verify(hexToBytes(signature), message(), hexToBytes(publicKey));
  } catch {
    return false;
  }
}

/**
 * Sign the PIN Moonlight shows the buyer, for the session of a lock
 * transaction. Returns the 64-byte signature in hex.
 */
export function signPin(secretKey: string, lockTxHash: string, pin: string): string {
  return bytesToHex(ed25519.sign(pinMessage(lockTxHash, pin), hexToBytes(secretKey)));
}

/** Whether the session key signed this PIN for this session. */
export function verifyPin(
  publicKey: string,
  lockTxHash: string,
  pin: string,
  signature: string,
): boolean {
  return verify(publicKey, () => pinMessage(lockTxHash, pin), signature);
}

/** Sign the size of the buyer's screen for a session. Returns the 64-byte signature in hex. */
export function signScreen(secretKey: string, lockTxHash: string, screen: Screen): string {
  return bytesToHex(ed25519.sign(screenMessage(lockTxHash, screen), hexToBytes(secretKey)));
}

/** Whether the session key signed this screen for this session. */
export function verifyScreen(
  publicKey: string,
  lockTxHash: string,
  screen: Screen,
  signature: string,
): boolean {
  return verify(publicKey, () => screenMessage(lockTxHash, screen), signature);
}

/**
 * Sign the game the buyer picked for a session, by its Steam app id: the one
 * the machine starts for them once they have signed in to Steam. Returns the
 * 64-byte signature in hex.
 */
export function signGame(secretKey: string, lockTxHash: string, appId: number): string {
  return bytesToHex(ed25519.sign(gameMessage(lockTxHash, appId), hexToBytes(secretKey)));
}

/** Whether the session key signed this game for this session. */
export function verifyGame(publicKey: string, lockTxHash: string, appId: number, signature: string): boolean {
  return verify(publicKey, () => gameMessage(lockTxHash, appId), signature);
}

/** Sign "this session is over". Returns the 64-byte signature in hex. */
export function signEnd(secretKey: string, lockTxHash: string): string {
  return bytesToHex(ed25519.sign(endMessage(lockTxHash), hexToBytes(secretKey)));
}

/** Whether the session key signed the end of this session. */
export function verifyEnd(publicKey: string, lockTxHash: string, signature: string): boolean {
  return verify(publicKey, () => endMessage(lockTxHash), signature);
}

/**
 * Sign "show me the invite of this session", asked at `at` (POSIX
 * milliseconds). The time keeps an overheard request from working later.
 */
export function signInviteRequest(secretKey: string, lockTxHash: string, at: number): string {
  return bytesToHex(ed25519.sign(inviteMessage(lockTxHash, at), hexToBytes(secretKey)));
}

/** Whether the session key asked for this session's invite at that time. */
export function verifyInviteRequest(
  publicKey: string,
  lockTxHash: string,
  at: number,
  signature: string,
): boolean {
  return verify(publicKey, () => inviteMessage(lockTxHash, at), signature);
}

/**
 * What an agent reports about a session:
 *
 *   accepted        the escrow passed its checks; detail: the host to add in
 *                   Moonlight, or nothing when the buyer plays in the browser
 *   refused         it did not; detail: why
 *   invite          the buyer's way into the stream from a browser; detail:
 *                   JSON { url, pin }, a secret between agent and buyer
 *   paired          the buyer is in: Sunshine took their PIN, or their
 *                   browser joined the stream
 *   pairing-failed  it did not; detail: why
 *   machine-problem the machine could not get ready for the buyer and has given
 *                   the session up; detail: why. The session stays open for
 *                   the buyer to end
 *   ended           the agent closed the session; detail: why
 *   claimed         the claim is submitted; detail: its transaction hash
 */
export const AGENT_REPORT_KINDS = [
  "accepted",
  "refused",
  "invite",
  "paired",
  "pairing-failed",
  "machine-problem",
  "ended",
  "claimed",
] as const;
export type AgentReportKind = (typeof AGENT_REPORT_KINDS)[number];

export type AgentReport = {
  lockTxHash: string;
  kind: AgentReportKind;
  detail: string;
  /** When the agent made the report: POSIX milliseconds. */
  at: number;
};

/** A CIP-8 signature: the COSE_Sign1 and the COSE_Key, both in hex. */
export type AgentSignature = { key: string; signature: string };

/** The text an agent signs for a report. */
export function agentReportMessage(report: AgentReport): string {
  return `cafe/agent/${JSON.stringify([report.lockTxHash, report.kind, report.at, report.detail])}`;
}

/** Sign a report with the agent's wallet; `address` is the wallet's own. */
export function signAgentReport(
  wallet: { signData(payload: string, address?: string): Promise<AgentSignature> },
  address: string,
  report: AgentReport,
): Promise<AgentSignature> {
  return wallet.signData(agentReportMessage(report), address);
}

/**
 * Whether the report was signed by the key whose hash is `claimKey`: the
 * agent of the listing the session belongs to. Anything malformed is false.
 */
export async function verifyAgentReport(
  report: AgentReport,
  signature: AgentSignature,
  claimKey: string,
): Promise<boolean> {
  try {
    const keyHash = keyHashOf(getPublicKeyFromCoseKey(signature.key));
    if (keyHash !== claimKey.toLowerCase()) return false;
    return await checkSignature(agentReportMessage(report), signature);
  } catch {
    return false;
  }
}

/** The payment key hash that made a CIP-8 signature over `message`, if it is one. */
async function signerOf(message: string, signature: AgentSignature): Promise<string | undefined> {
  try {
    const keyHash = keyHashOf(getPublicKeyFromCoseKey(signature.key));
    return (await checkSignature(message, signature)) ? keyHash : undefined;
  } catch {
    return undefined;
  }
}

/**
 * What an agent says about the machine it runs on, signed like its reports:
 *
 *   describe   what the machine is; detail: JSON of its hardware, installed
 *              games, location and the agent's address, and whether Steam is
 *              all it offers
 *   heartbeat  the agent is running; detail: JSON { lovelace }, its balance
 *   view       the agent asks for what the buyer of a session left for it;
 *              detail: the session's lock transaction hash
 */
export const LISTING_NOTE_KINDS = ["describe", "heartbeat", "view"] as const;
export type ListingNote = {
  kind: (typeof LISTING_NOTE_KINDS)[number];
  /** When the agent made it: POSIX milliseconds. */
  at: number;
  detail: string;
};

/** The text an agent signs for a note about its machine. */
export function listingNoteMessage(note: ListingNote): string {
  return `cafe/listing/${JSON.stringify([note.kind, note.at, note.detail])}`;
}

export function signListingNote(
  wallet: { signData(payload: string, address?: string): Promise<AgentSignature> },
  address: string,
  note: ListingNote,
): Promise<AgentSignature> {
  return wallet.signData(listingNoteMessage(note), address);
}

/**
 * The claim key (payment key hash) that signed this note: the agent it comes
 * from. Undefined when the signature is not one over exactly this note.
 */
export function listingNoteSigner(note: ListingNote, signature: AgentSignature): Promise<string | undefined> {
  return signerOf(listingNoteMessage(note), signature);
}

/**
 * What a seller sets for a listing, signed with the wallet they are paid to.
 * The signature ties three things together: the agent's key, the address the
 * agent's claims pay, and the listing. The first one accepted makes the
 * seller the listing's owner; later ones change its price, hours and name.
 */
export type SellerTerms = {
  /** Payment key hash of the agent. */
  claimKey: string;
  /** Where the seller is paid: the address of the wallet that signs. */
  payout: string;
  listingId: string;
  /** Lovelace. */
  pricePerMinute: number;
  maxMinutes: number;
  /** When the machine is for rent: minutes of the day, UTC. Equal: always. */
  openFrom: number;
  openTo: number;
  /** What the seller calls the machine; empty: the name of its graphics card. */
  name: string;
  /** When they were signed: POSIX milliseconds. A listing takes only terms newer than its last. */
  at: number;
  /** The seller has taken the machine off the market for now; its agent keeps running. */
  paused: boolean;
};

/** The text a seller's wallet signs. */
export function sellerTermsMessage(terms: SellerTerms): string {
  return `cafe/seller/${JSON.stringify([
    terms.claimKey,
    terms.payout,
    terms.listingId,
    terms.pricePerMinute,
    terms.maxMinutes,
    terms.openFrom,
    terms.openTo,
    terms.at,
    terms.name,
    terms.paused,
  ])}`;
}

export function signSellerTerms(
  wallet: { signData(payload: string, address?: string): Promise<AgentSignature> },
  address: string,
  terms: SellerTerms,
): Promise<AgentSignature> {
  return wallet.signData(sellerTermsMessage(terms), address);
}

/** Whether the payment key of `terms.payout` signed exactly these terms. */
export async function verifySellerTerms(terms: SellerTerms, signature: AgentSignature): Promise<boolean> {
  try {
    const owner = deserializeAddress(terms.payout).pubKeyHash;
    return owner !== "" && (await signerOf(sellerTermsMessage(terms), signature)) === owner;
  } catch {
    return false;
  }
}

/**
 * What a buyer can say about a settled session: one to five stars and any of
 * these tags. There is no free text.
 */
export const RATING_TAGS = ["smooth", "low-lag", "laggy", "didnt-start", "great-games"] as const;
export type RatingTag = (typeof RATING_TAGS)[number];
export type Rating = { stars: number; tags: RatingTag[] };

/** Whether `rating` is one: whole stars from 1 to 5, and known tags, each once. */
export function isRating(rating: unknown): rating is Rating {
  if (typeof rating !== "object" || rating === null) return false;
  const { stars, tags } = rating as Partial<Rating>;
  return (
    typeof stars === "number" &&
    Number.isInteger(stars) &&
    stars >= 1 &&
    stars <= 5 &&
    Array.isArray(tags) &&
    tags.every((tag) => (RATING_TAGS as readonly string[]).includes(tag)) &&
    new Set(tags).size === tags.length
  );
}

/** The text signed for a rating: the tags in the order of RATING_TAGS, whatever order they were picked in. */
export function ratingMessage(lockTxHash: string, rating: Rating): string {
  if (!isRating(rating)) throw new Error("A rating is { stars: 1 to 5, tags }");
  const tags = RATING_TAGS.filter((tag) => rating.tags.includes(tag));
  return `cafe/rating/${lock(lockTxHash)}/${rating.stars}/${tags.join(",")}`;
}

/** Sign the rating of a session with its session key. Returns the 64-byte signature in hex. */
export function signRating(secretKey: string, lockTxHash: string, rating: Rating): string {
  return bytesToHex(ed25519.sign(text(ratingMessage(lockTxHash, rating)), hexToBytes(secretKey)));
}

/** Whether the session key signed this rating of this session. */
export function verifyRating(publicKey: string, lockTxHash: string, rating: Rating, signature: string): boolean {
  return verify(publicKey, () => text(ratingMessage(lockTxHash, rating)), signature);
}

/**
 * Sign the rating with the buyer's wallet instead: for a buyer whose browser
 * no longer holds the session key. `address` is the wallet's own.
 */
export function signRatingWithWallet(
  wallet: { signData(payload: string, address?: string): Promise<AgentSignature> },
  address: string,
  lockTxHash: string,
  rating: Rating,
): Promise<AgentSignature> {
  return wallet.signData(ratingMessage(lockTxHash, rating), address);
}

/** Whether the payment key of `buyer`, the address the escrow names, signed this rating. */
export async function verifyRatingByWallet(
  buyer: string,
  lockTxHash: string,
  rating: Rating,
  signature: AgentSignature,
): Promise<boolean> {
  try {
    const owner = deserializeAddress(buyer).pubKeyHash;
    return owner !== "" && (await signerOf(ratingMessage(lockTxHash, rating), signature)) === owner;
  } catch {
    return false;
  }
}
