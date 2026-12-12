import { machineName } from "../shared/hardware";
import { AGENT_MIN_LOVELACE } from "../shared/money";

import type { Db } from "./db";
import { walletId } from "./keys";

/** A game installed on the machine, as Steam knows it. */
export type SteamGame = { appId: number; name: string };

export type Listing = {
  id: string;
  /** What the machine is called: the seller's name for it, else its graphics card's. */
  title: string;
  /** The name the seller gave it; empty while they gave none. */
  name: string;
  gpu: string;
  vramGb: number;
  cpu: string;
  ramGb: number;
  os: string;
  city: string;
  country: string;
  /** The names of the installed games. */
  games: string[];
  steam: SteamGame[];
  /**
   * Steam is all the machine offers: a buyer plays the installed games with
   * their own Steam account, can pick one to have started, and can add none.
   */
  steamOnly: boolean;
  /** Lovelace. */
  pricePerMinute: number;
  /** The longest a single rental may be. */
  maxMinutes: number;
  description: string;
  /** Where the seller is paid; null until a seller has signed for the listing. */
  seller: string | null;
  /**
   * Who the seller is, whichever of their addresses is paid: the payment key
   * hash of `seller`. The id of their public page, and what a connected
   * wallet is compared with to know its own machines.
   */
  sellerKey: string | null;
  /** Payment key hash of the seller's agent: the only key that can claim. */
  claimKey: string;
  /** The agent's own address, which pays the fees of its claims. */
  agentAddress: string | null;
  /** What the agent last said it holds, in lovelace. */
  agentLovelace: number | null;
  /** The agent holds too little to be sure of claiming. */
  lowBalance: boolean;
  /** When the agent was last heard from, by the server's clock. */
  lastSeenAt: number | null;
  /** The agent was heard from in the last 90 seconds. */
  online: boolean;
  /** When the machine is for rent: minutes of the day, UTC. Equal: always. */
  openFrom: number;
  openTo: number;
  /** Whether it is for rent at this time of day. */
  open: boolean;
  /** Somebody's session is running on the machine right now. */
  inUse: boolean;
  /** The seller has taken it off the market for now: its agent runs, nobody can rent it. */
  paused: boolean;
  /** Its agent's last heartbeat said the machine is still starting up (Steam not ready): nobody can rent it yet. */
  starting: boolean;
};

export type ListingFilters = {
  gpu?: string;
  /** A country. */
  location?: string;
  /** Lovelace per minute, inclusive. */
  maxPrice?: number;
  /** The exact name of an installed game. */
  game?: string;
};

/** An agent that has not been heard from for this long is offline. */
export const ONLINE_WINDOW_MS = 90_000;
/** Below this an agent may not be able to pay for a claim. */
export const LOW_BALANCE_LOVELACE = AGENT_MIN_LOVELACE;

export type ListingRow = {
  id: string;
  title: string;
  gpu: string;
  vram_gb: number;
  cpu: string;
  ram_gb: number;
  os: string;
  city: string;
  country: string;
  games: string;
  steam: string;
  price_per_minute: number;
  max_minutes: number;
  seller: string;
  claim_key: string;
  description: string;
  agent_address: string | null;
  agent_lovelace: number | null;
  described_at: number | null;
  heartbeat_at: number | null;
  last_seen_at: number | null;
  onboard_hash: string | null;
  onboard_at: number | null;
  bind_token: string | null;
  bound_at: number | null;
  terms_at: number | null;
  open_from: number;
  open_to: number;
  name: string;
  steam_only: number;
  paused: number;
  starting: number;
  in_use: number;
};

/** Whether `now` falls in the daily hours from..to (minutes of the day, UTC). */
export function isOpen(openFrom: number, openTo: number, now: number): boolean {
  if (openFrom === openTo) return true;
  const minute = Math.floor((((now % 86_400_000) + 86_400_000) % 86_400_000) / 60_000);
  return openFrom < openTo ? minute >= openFrom && minute < openTo : minute >= openFrom || minute < openTo;
}

const fromRow = (row: ListingRow, now: number): Listing => ({
  id: row.id,
  title: machineName(row.name, row.gpu),
  name: row.name,
  gpu: row.gpu,
  vramGb: row.vram_gb,
  cpu: row.cpu,
  ramGb: row.ram_gb,
  os: row.os,
  city: row.city,
  country: row.country,
  games: JSON.parse(row.games) as string[],
  steam: JSON.parse(row.steam) as SteamGame[],
  steamOnly: row.steam_only === 1,
  pricePerMinute: row.price_per_minute,
  maxMinutes: row.max_minutes,
  description: row.description,
  seller: row.bound_at === null ? null : row.seller,
  sellerKey: row.bound_at === null ? null : walletId(row.seller),
  claimKey: row.claim_key,
  agentAddress: row.agent_address,
  agentLovelace: row.agent_lovelace,
  lowBalance: row.agent_lovelace !== null && row.agent_lovelace < LOW_BALANCE_LOVELACE,
  lastSeenAt: row.last_seen_at,
  online: row.last_seen_at !== null && now - row.last_seen_at < ONLINE_WINDOW_MS,
  openFrom: row.open_from,
  openTo: row.open_to,
  open: isOpen(row.open_from, row.open_to, now),
  inUse: row.in_use === 1,
  paused: row.paused === 1,
  starting: row.starting === 1,
});

// A session holds its machine from registration until it ends, and at most
// for the minutes it rented, counted from the pairing once there is one: a
// session nobody ended does not block the station for good.
const SELECT_LISTING = `
  SELECT listings.*, EXISTS (
    SELECT 1 FROM sessions
    WHERE sessions.listing_id = listings.id AND sessions.status = 'active'
      AND COALESCE(
            (SELECT MIN(at) FROM session_events
              WHERE session_events.lock_tx_hash = sessions.lock_tx_hash AND kind = 'paired'),
            sessions.started_at
          ) + sessions.max_minutes * 60000 > ?
  ) AS in_use
  FROM listings
`;

/**
 * The listings on offer, those with a seller, that pass every filter that is
 * set; cheapest first.
 */
export function listListings(db: Db, filters: ListingFilters, now = Date.now()): Listing[] {
  const where: string[] = ["bound_at IS NOT NULL"];
  const values: (string | number)[] = [now];
  if (filters.gpu) {
    where.push("gpu = ?");
    values.push(filters.gpu);
  }
  if (filters.location) {
    where.push("country = ?");
    values.push(filters.location);
  }
  if (filters.maxPrice !== undefined) {
    where.push("price_per_minute <= ?");
    values.push(filters.maxPrice);
  }
  if (filters.game) {
    where.push("EXISTS (SELECT 1 FROM json_each(listings.games) WHERE value = ?)");
    values.push(filters.game);
  }
  const rows = db
    .prepare(`${SELECT_LISTING} WHERE ${where.join(" AND ")} ORDER BY price_per_minute, id`)
    .all(...values) as ListingRow[];
  return rows.map((row) => fromRow(row, now));
}

/** One listing, also when it has no seller yet. */
export function getListing(db: Db, id: string, now = Date.now()): Listing | undefined {
  const row = db.prepare(`${SELECT_LISTING} WHERE id = ?`).get(now, id) as ListingRow | undefined;
  return row && fromRow(row, now);
}

/** What the filters can be set to: only values some listing on offer has. */
export function filterOptions(db: Db): {
  gpus: string[];
  locations: string[];
  games: string[];
  maxPrice: number;
} {
  const column = (sql: string) =>
    (db.prepare(sql).all() as { value: string }[])
      .map((row) => row.value)
      .sort((a, b) => a.localeCompare(b));
  const offered = "bound_at IS NOT NULL";
  const { maxPrice } = db
    .prepare(`SELECT COALESCE(MAX(price_per_minute), 0) AS maxPrice FROM listings WHERE ${offered}`)
    .get() as { maxPrice: number };
  return {
    gpus: column(`SELECT DISTINCT gpu AS value FROM listings WHERE ${offered}`),
    locations: column(`SELECT DISTINCT country AS value FROM listings WHERE ${offered}`),
    games: column(`SELECT DISTINCT value FROM listings, json_each(listings.games) WHERE ${offered}`),
    maxPrice,
  };
}

/** The listings a wallet is the seller of, by the wallet's id (see keys.ts); cheapest first. */
export function listingsOfSeller(db: Db, sellerKey: string, now = Date.now()): Listing[] {
  return listListings(db, {}, now).filter((listing) => listing.sellerKey === sellerKey);
}
