import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

import Database from "better-sqlite3";

export type Db = Database.Database;

// Amounts are lovelace and times are POSIX milliseconds, both as integers.
// A session is keyed by its lock transaction: with the output index that is
// the escrow reference every receipt is signed over.
const SCHEMA = `
  -- A machine for rent. What it is comes from its agent (signed with the
  -- claim key), what it costs and who is paid from its seller (signed with
  -- the wallet of "seller"). Until a seller is bound (bound_at) it is not
  -- offered. onboard_hash, onboard_at and bind_token belong to the one-time
  -- link that binds the seller (good for a day from onboard_at) and are never
  -- part of an answer to the public.
  CREATE TABLE IF NOT EXISTS listings (
    id               TEXT PRIMARY KEY,
    title            TEXT NOT NULL,
    gpu              TEXT NOT NULL,
    vram_gb          INTEGER NOT NULL,
    cpu              TEXT NOT NULL,
    ram_gb           INTEGER NOT NULL,
    os               TEXT NOT NULL,
    city             TEXT NOT NULL,
    country          TEXT NOT NULL,
    games            TEXT NOT NULL,
    price_per_minute INTEGER NOT NULL,
    max_minutes      INTEGER NOT NULL,
    seller           TEXT NOT NULL,
    claim_key        TEXT NOT NULL,
    description      TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    lock_tx_hash     TEXT PRIMARY KEY,
    output_index     INTEGER NOT NULL,
    listing_id       TEXT NOT NULL REFERENCES listings (id),
    buyer            TEXT NOT NULL,
    session_vk       TEXT NOT NULL,
    price_per_minute INTEGER NOT NULL,
    max_minutes      INTEGER NOT NULL,
    locked_lovelace  INTEGER NOT NULL,
    deadline         INTEGER NOT NULL,
    status           TEXT NOT NULL CHECK (status IN ('active', 'ended', 'settled')),
    started_at       INTEGER NOT NULL,
    ended_at         INTEGER
  );
  CREATE TABLE IF NOT EXISTS receipts (
    lock_tx_hash     TEXT NOT NULL REFERENCES sessions (lock_tx_hash),
    minutes          INTEGER NOT NULL,
    signature        TEXT NOT NULL,
    received_at      INTEGER NOT NULL,
    PRIMARY KEY (lock_tx_hash, minutes)
  );
  -- The Moonlight PIN the buyer typed, signed with the session key; the
  -- latest one is the one the agent hands to Sunshine.
  CREATE TABLE IF NOT EXISTS pins (
    lock_tx_hash     TEXT NOT NULL REFERENCES sessions (lock_tx_hash),
    pin              TEXT NOT NULL,
    signature        TEXT NOT NULL,
    submitted_at     INTEGER NOT NULL,
    PRIMARY KEY (lock_tx_hash, submitted_at)
  );
  -- The size of the buyer's screen, signed with the session key; the agent
  -- puts the machine's display in the nearest mode it has.
  CREATE TABLE IF NOT EXISTS screens (
    lock_tx_hash     TEXT PRIMARY KEY REFERENCES sessions (lock_tx_hash),
    width            INTEGER NOT NULL,
    height           INTEGER NOT NULL,
    hz               INTEGER NOT NULL,
    signature        TEXT NOT NULL,
    submitted_at     INTEGER NOT NULL,
    -- The device pixel ratio in percent; width and height are CSS pixels.
    scale            INTEGER NOT NULL DEFAULT 100
  );
  -- The game the buyer picked before renting, by its Steam app id, signed
  -- with the session key; the agent starts it once they are signed in to
  -- Steam, if it is one of the machine's installed games.
  CREATE TABLE IF NOT EXISTS picks (
    lock_tx_hash     TEXT PRIMARY KEY REFERENCES sessions (lock_tx_hash),
    app_id           INTEGER NOT NULL,
    signature        TEXT NOT NULL,
    submitted_at     INTEGER NOT NULL
  );
  -- What happened to a session besides receipts: the agent's signed reports
  -- (kind as the agent names it, "at" by the agent's clock) and the buyer's
  -- signed end signal (kind "end-signal", detail: the signature).
  CREATE TABLE IF NOT EXISTS session_events (
    lock_tx_hash     TEXT NOT NULL REFERENCES sessions (lock_tx_hash),
    kind             TEXT NOT NULL,
    detail           TEXT NOT NULL,
    at               INTEGER NOT NULL,
    PRIMARY KEY (lock_tx_hash, kind, at)
  );
  -- The buyer's way into the stream from a browser, as the agent made it:
  -- a link and a PIN. A secret: read only for a request the session key
  -- signed, and deleted when the session is over.
  CREATE TABLE IF NOT EXISTS invites (
    lock_tx_hash     TEXT PRIMARY KEY REFERENCES sessions (lock_tx_hash),
    url              TEXT NOT NULL,
    pin              TEXT NOT NULL,
    made_at          INTEGER NOT NULL
  );
  -- What the buyer said about a settled session: one to five stars and tags
  -- (a JSON list), signed with the session key or the buyer's wallet. One
  -- per session, and never changed.
  CREATE TABLE IF NOT EXISTS ratings (
    lock_tx_hash     TEXT PRIMARY KEY REFERENCES sessions (lock_tx_hash),
    stars            INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
    tags             TEXT NOT NULL,
    signature        TEXT NOT NULL,
    rated_at         INTEGER NOT NULL
  );
  -- The five-minute spans in which a machine's agent was heard from: "slot"
  -- is the time divided by five minutes. What uptime is worked out from.
  CREATE TABLE IF NOT EXISTS uptime (
    listing_id       TEXT NOT NULL REFERENCES listings (id),
    slot             INTEGER NOT NULL,
    PRIMARY KEY (listing_id, slot)
  ) WITHOUT ROWID;
`;

/** Open (and create, if needed) a database; ":memory:" gives a throwaway one. */
export function openDb(path: string): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

/** Columns added to listings since the first version, in order. */
const LISTING_COLUMNS: [name: string, type: string][] = [
  ["steam", "TEXT NOT NULL DEFAULT '[]'"],
  ["agent_address", "TEXT"],
  ["agent_lovelace", "INTEGER"],
  ["described_at", "INTEGER"],
  ["heartbeat_at", "INTEGER"],
  ["last_seen_at", "INTEGER"],
  ["onboard_hash", "TEXT"],
  ["bind_token", "TEXT"],
  ["bound_at", "INTEGER"],
  ["terms_at", "INTEGER"],
  ["open_from", "INTEGER NOT NULL DEFAULT 0"],
  ["open_to", "INTEGER NOT NULL DEFAULT 0"],
  ["name", "TEXT NOT NULL DEFAULT ''"],
  ["steam_only", "INTEGER NOT NULL DEFAULT 0"],
  ["paused", "INTEGER NOT NULL DEFAULT 0"],
  ["onboard_at", "INTEGER"],
  ["starting", "INTEGER NOT NULL DEFAULT 0"],
];

/**
 * Bring a database of an earlier version up to date. Listings used to be
 * written by hand with a fixed "online" flag; those stay, without a bound
 * seller, until their agent and seller claim them.
 */
function migrate(db: Db): void {
  const columns = () => (db.pragma("table_info(listings)") as { name: string }[]).map((column) => column.name);
  if (columns().includes("online")) db.exec("ALTER TABLE listings DROP COLUMN online");
  const present = columns();
  for (const [name, type] of LISTING_COLUMNS) {
    if (!present.includes(name)) db.exec(`ALTER TABLE listings ADD COLUMN ${name} ${type}`);
  }
  // A screen used to be told in device pixels, without its pixel ratio.
  const screens = (db.pragma("table_info(screens)") as { name: string }[]).map((column) => column.name);
  if (!screens.includes("scale")) db.exec("ALTER TABLE screens ADD COLUMN scale INTEGER NOT NULL DEFAULT 100");
}
