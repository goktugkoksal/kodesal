import { createHash } from "node:crypto";

import {
  claimKeyOf,
  listingNoteSigner,
  verifySellerTerms,
  type AgentSignature,
  type ListingNote,
  type SellerTerms,
} from "kodesal-off-chain";

import { MAX_MACHINE_NAME } from "../shared/hardware";

import type { Db } from "./db";
import { ApiError } from "./errors";
import type { ListingRow, SteamGame } from "./listings";

// How a machine gets onto the marketplace, and who may change what about it.
//
//   The agent on the machine describes it (hardware, installed games,
//   location) and sends a heartbeat every 30 seconds. Both are signed with
//   its claim key, which is what identifies the listing: nobody else can
//   write those fields or make the machine look online.
//
//   The seller sets the price, the hours and the machine's name, signed with the wallet the
//   claims pay. The first such signature binds that wallet to the listing,
//   and is taken only together with the secret of the onboarding link the
//   agent printed on its own machine, so that a stranger cannot make
//   themselves the payee of somebody else's agent. That secret works once,
//   and for a day from when the agent announced it. From then on only that
//   wallet's signature changes the terms.

/** Signed times may be this far from the server's clock. */
const CLOCK_WINDOW_MS = 5 * 60_000;
const MAX_GAMES = 500;
export const MIN_PRICE_PER_MINUTE = 10_000;
export const MAX_PRICE_PER_MINUTE = 100_000_000;
export const MAX_RENTAL_MINUTES = 24 * 60;
/** How long an onboarding link binds a seller, from when its agent announced it. */
export const ONBOARD_TTL_MS = 24 * 60 * 60_000;

/** The span a heartbeat marks its machine as up for (see the uptime table). */
export const UPTIME_SLOT_MS = 5 * 60_000;

export type Signed = { at: number; detail: string; signature: AgentSignature };

/** What the agent detected about its machine. */
export type Description = {
  agentAddress: string;
  gpu: string;
  vramGb: number;
  cpu: string;
  ramGb: number;
  os: string;
  city: string;
  country: string;
  games: SteamGame[];
  /** Steam is all the machine offers; an agent that does not say is taken to offer its desktop. */
  steamOnly: boolean;
  /** SHA-256 of the secret in the agent's onboarding link, in hex. */
  onboardHash?: string;
};

/** What an agent is told about its listing. */
export type AgentAnswer = {
  id: string;
  /** The seller bound to the listing; null while there is none. */
  seller: string | null;
  /** The onboarding secret the seller was bound with, for the agent to recognise. */
  token: string | null;
  /** The seller has paused the machine: the agent runs on and takes no new rental. */
  paused: boolean;
};

/** The checks that need cryptography, so tests can stand in for them. */
export type Checks = {
  signer(note: ListingNote, signature: AgentSignature): Promise<string | undefined>;
  keyOf(address: string): string;
  verifyTerms(terms: SellerTerms, signature: AgentSignature): Promise<boolean>;
};
const REAL: Checks = { signer: listingNoteSigner, keyOf: claimKeyOf, verifyTerms: verifySellerTerms };

export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

const byAgent = (db: Db, claimKey: string) =>
  db.prepare("SELECT * FROM listings WHERE claim_key = ? ORDER BY id LIMIT 1").get(claimKey) as
    | ListingRow
    | undefined;

const answer = (row: ListingRow): AgentAnswer => ({
  id: row.id,
  seller: row.bound_at === null ? null : row.seller,
  token: row.bound_at === null ? null : row.bind_token,
  paused: row.paused === 1,
});

/** The claim key that signed an agent's note; refuses anything else. */
async function agentOf(
  kind: ListingNote["kind"],
  request: Signed,
  now: number,
  checks: Pick<Checks, "signer"> = REAL,
): Promise<string> {
  const { at, detail, signature } = request ?? {};
  if (
    !Number.isSafeInteger(at) ||
    typeof detail !== "string" ||
    detail.length > 100_000 ||
    typeof signature?.key !== "string" ||
    typeof signature?.signature !== "string"
  ) {
    throw new ApiError(400, "An agent's note is { at, detail, signature: { key, signature } }");
  }
  if (Math.abs(now - at) > CLOCK_WINDOW_MS) {
    throw new ApiError(422, "The note's time is more than five minutes from the server's clock");
  }
  const claimKey = await checks.signer({ kind, at, detail }, signature);
  if (claimKey === undefined) throw new ApiError(403, "The note is not signed by an agent's key");
  return claimKey;
}

const text = (value: unknown, max: number) =>
  typeof value === "string" && value.trim().length > 0 && value.length <= max ? value.trim() : undefined;
const whole = (value: unknown, min: number, max: number) =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : undefined;

function parseDescription(detail: string): Description | undefined {
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(detail) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  if (json === null || typeof json !== "object" || !Array.isArray(json.games) || json.games.length > MAX_GAMES) {
    return undefined;
  }
  const games: SteamGame[] = [];
  for (const game of json.games as { appId?: unknown; name?: unknown }[]) {
    const appId = whole(game?.appId, 1, 2 ** 32);
    const name = text(game?.name, 120);
    if (appId === undefined || name === undefined) return undefined;
    games.push({ appId, name });
  }
  const description = {
    agentAddress: text(json.agentAddress, 200),
    gpu: text(json.gpu, 80),
    vramGb: whole(json.vramGb, 0, 1024),
    cpu: text(json.cpu, 120),
    ramGb: whole(json.ramGb, 1, 8192),
    os: text(json.os, 80),
    city: text(json.city, 80),
    country: text(json.country, 80),
    games,
    steamOnly: json.steamOnly === undefined ? false : json.steamOnly === true ? true : json.steamOnly === false ? false : undefined,
    onboardHash: json.onboardHash === undefined ? undefined : String(json.onboardHash),
  };
  if (Object.entries(description).some(([key, value]) => key !== "onboardHash" && value === undefined)) {
    return undefined;
  }
  if (description.onboardHash !== undefined && !/^[0-9a-f]{64}$/.test(description.onboardHash)) return undefined;
  return description as Description;
}

/**
 * An agent describes its machine: creates the listing of its claim key, or
 * brings it up to date. Counts as a heartbeat too.
 */
export async function describeListing(db: Db, request: Signed, now: number, checks = REAL): Promise<AgentAnswer> {
  const claimKey = await agentOf("describe", request, now, checks);
  const described = parseDescription(request.detail);
  if (described === undefined) {
    throw new ApiError(
      400,
      "A description is { agentAddress, gpu, vramGb, cpu, ramGb, os, city, country, games: [{ appId, name }], steamOnly?, onboardHash? }",
    );
  }
  let owner: string | undefined;
  try {
    owner = checks.keyOf(described.agentAddress);
  } catch {
    owner = undefined;
  }
  if (owner !== claimKey) throw new ApiError(422, "agentAddress is not the address of the key that signed");

  const known = byAgent(db, claimKey);
  if (known?.described_at != null && request.at <= known.described_at) {
    throw new ApiError(409, "A newer description of this machine is already here");
  }
  const id = known?.id ?? `pc-${claimKey.slice(0, 12)}`;
  if (known === undefined && db.prepare("SELECT 1 FROM listings WHERE id = ?").get(id) !== undefined) {
    throw new ApiError(409, `The listing id ${id} is taken`);
  }
  const values = {
    id,
    // Shown only through machineName, which prefers the seller's name.
    title: described.gpu,
    gpu: described.gpu,
    vramGb: described.vramGb,
    cpu: described.cpu,
    ramGb: described.ramGb,
    os: described.os,
    city: described.city,
    country: described.country,
    games: JSON.stringify(described.games.map((game) => game.name)),
    steam: JSON.stringify(described.games),
    steamOnly: described.steamOnly ? 1 : 0,
    claimKey,
    agentAddress: described.agentAddress,
    at: request.at,
    now,
    onboardHash: described.onboardHash ?? null,
  };
  if (known === undefined) {
    db.prepare(
      `INSERT INTO listings (
         id, title, gpu, vram_gb, cpu, ram_gb, os, city, country, games, steam, price_per_minute,
         max_minutes, seller, claim_key, description, agent_address, described_at, last_seen_at, onboard_hash,
         onboard_at, steam_only
       ) VALUES (
         @id, @title, @gpu, @vramGb, @cpu, @ramGb, @os, @city, @country, @games, @steam, 0,
         0, '', @claimKey, '', @agentAddress, @at, @now, @onboardHash,
         CASE WHEN @onboardHash IS NULL THEN NULL ELSE @now END, @steamOnly
       )`,
    ).run(values);
  } else {
    // The secret of the onboarding link is replaced only while it can still
    // be used: a bound listing keeps none. Its day starts when its hash is
    // first heard, and announcing the same one again does not extend it.
    db.prepare(
      `UPDATE listings SET
         title = @title, gpu = @gpu, vram_gb = @vramGb, cpu = @cpu, ram_gb = @ramGb, os = @os,
         city = @city, country = @country, games = @games, steam = @steam, steam_only = @steamOnly, description = '',
         agent_address = @agentAddress, described_at = @at, last_seen_at = @now,
         onboard_at = CASE
           WHEN bound_at IS NOT NULL THEN NULL
           WHEN @onboardHash IS NULL OR @onboardHash IS onboard_hash THEN COALESCE(onboard_at, @now)
           ELSE @now END,
         onboard_hash = CASE WHEN bound_at IS NULL THEN COALESCE(@onboardHash, onboard_hash) ELSE NULL END
       WHERE id = @id`,
    ).run({ ...values, claimKey: undefined });
  }
  return answer(byAgent(db, claimKey)!);
}

/** An agent says it is running, and what it holds. Makes its listing "online". */
export async function heartbeat(db: Db, request: Signed, now: number, checks = REAL): Promise<AgentAnswer> {
  const claimKey = await agentOf("heartbeat", request, now, checks);
  let lovelace: unknown;
  let state: unknown;
  try {
    ({ lovelace, state } = JSON.parse(request.detail) as { lovelace?: unknown; state?: unknown });
  } catch {
    lovelace = undefined;
  }
  if ((lovelace !== null && whole(lovelace, 0, Number.MAX_SAFE_INTEGER) === undefined) || (state !== undefined && state !== "starting")) {
    throw new ApiError(
      400,
      'A heartbeat\'s detail is { lovelace, state? }: the agent\'s balance, or null when unknown, and state "starting" while the machine cannot take a buyer yet',
    );
  }
  const known = byAgent(db, claimKey);
  if (known === undefined) throw new ApiError(404, "No listing belongs to this agent's key: describe the machine first");
  if (known.heartbeat_at !== null && request.at <= known.heartbeat_at) {
    throw new ApiError(409, "A newer heartbeat of this agent is already here");
  }
  db.prepare(
    `UPDATE listings SET heartbeat_at = ?, last_seen_at = ?, agent_lovelace = COALESCE(?, agent_lovelace), starting = ?
     WHERE id = ?`,
  ).run(request.at, now, lovelace, state === "starting" ? 1 : 0, known.id);
  db.prepare("INSERT OR IGNORE INTO uptime VALUES (?, ?)").run(known.id, Math.floor(now / UPTIME_SLOT_MS));
  return answer(byAgent(db, claimKey)!);
}

/**
 * A machine's name as a seller may set it: one line of at most
 * MAX_MACHINE_NAME characters, none of them a control character. Nothing or
 * blank is "no name". Undefined when it is not such a name.
 */
function machineNameOf(value: unknown): string | undefined {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") return undefined;
  const name = value.trim();
  return name.length <= MAX_MACHINE_NAME && !/[\u0000-\u001f\u007f]/.test(name) ? name : undefined;
}

export type TermsRequest = {
  payout: string;
  pricePerMinute: number;
  maxMinutes: number;
  openFrom: number;
  openTo: number;
  /** What the seller calls the machine; left out or empty: its graphics card's name. */
  name?: string;
  /** Take the machine off the market for now; left out: it is available. */
  paused?: boolean;
  at: number;
  signature: AgentSignature;
  /** The secret of the agent's onboarding link; needed to become the seller. */
  token?: string;
};

/**
 * A seller sets the price, hours and name of a listing. The first time, with the
 * onboarding secret, this makes the signing wallet the listing's seller.
 */
export async function setTerms(
  db: Db,
  listingId: string,
  request: TermsRequest,
  now: number,
  checks = REAL,
): Promise<void> {
  const row = db.prepare("SELECT * FROM listings WHERE id = ?").get(listingId) as ListingRow | undefined;
  if (row === undefined) throw new ApiError(404, `No listing "${listingId}"`);
  const { payout, at, signature, token } = request ?? {};
  const pricePerMinute = whole(request?.pricePerMinute, MIN_PRICE_PER_MINUTE, MAX_PRICE_PER_MINUTE);
  const maxMinutes = whole(request?.maxMinutes, 1, MAX_RENTAL_MINUTES);
  const openFrom = whole(request?.openFrom, 0, 1439);
  const openTo = whole(request?.openTo, 0, 1439);
  const name = machineNameOf(request?.name);
  const paused = request?.paused ?? false;
  if (
    typeof payout !== "string" ||
    payout.length > 200 ||
    pricePerMinute === undefined ||
    maxMinutes === undefined ||
    openFrom === undefined ||
    openTo === undefined ||
    name === undefined ||
    typeof paused !== "boolean" ||
    !Number.isSafeInteger(at) ||
    typeof signature?.key !== "string" ||
    typeof signature?.signature !== "string" ||
    (token !== undefined && typeof token !== "string")
  ) {
    throw new ApiError(
      400,
      `Terms are { payout, pricePerMinute (${MIN_PRICE_PER_MINUTE} to ${MAX_PRICE_PER_MINUTE} lovelace), maxMinutes (1 to ${MAX_RENTAL_MINUTES}), openFrom and openTo (minutes of the day, UTC), name? (at most ${MAX_MACHINE_NAME} characters), paused?, at, signature: { key, signature }, token? }`,
    );
  }
  if (Math.abs(now - at) > CLOCK_WINDOW_MS) {
    throw new ApiError(422, "The time these terms were signed is more than five minutes from the server's clock");
  }
  const terms: SellerTerms = {
    claimKey: row.claim_key,
    payout,
    listingId,
    pricePerMinute,
    maxMinutes,
    openFrom,
    openTo,
    name,
    at,
    paused,
  };
  if (!(await checks.verifyTerms(terms, signature))) {
    throw new ApiError(403, "These terms are not signed by the wallet of the payout address");
  }
  if (row.bound_at === null) {
    if (token === undefined || row.onboard_hash === null || sha256(token) !== row.onboard_hash) {
      throw new ApiError(403, "This listing has no seller yet, and only the onboarding link its agent printed makes one");
    }
    if (row.onboard_at === null || now - row.onboard_at > ONBOARD_TTL_MS) {
      throw new ApiError(
        403,
        "This onboarding link has expired: its agent prints a new one (`npm start onboard` on the machine)",
      );
    }
  } else if (row.seller !== payout) {
    throw new ApiError(403, "Only the seller of this listing changes its terms");
  } else if (row.terms_at !== null && at <= row.terms_at) {
    // The time in the signed terms is their nonce: the same terms sent a
    // second time, or older ones sent late, change nothing.
    throw new ApiError(409, "Newer terms of this listing are already here");
  }
  db.prepare(
    `UPDATE listings SET
       price_per_minute = @pricePerMinute, max_minutes = @maxMinutes, open_from = @openFrom,
       open_to = @openTo, name = @name, paused = @paused, terms_at = @at, seller = @payout,
       bound_at = COALESCE(bound_at, @now),
       bind_token = CASE WHEN bound_at IS NULL THEN @token ELSE bind_token END,
       onboard_hash = NULL, onboard_at = NULL
     WHERE id = @listingId`,
  ).run({ pricePerMinute, maxMinutes, openFrom, openTo, name, paused: paused ? 1 : 0, at, payout, now, token: token ?? null, listingId });
}
