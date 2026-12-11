import type { Db } from "./db";

/** A machine as its seed file describes it: everything but who gets paid. */
export type ListingSeed = {
  id: string;
  title: string;
  gpu: string;
  vramGb: number;
  cpu: string;
  ramGb: number;
  os: string;
  city: string;
  country: string;
  games: string[];
  /** Lovelace. */
  pricePerMinute: number;
  /** The longest a single rental may be. */
  maxMinutes: number;
  online: boolean;
  description: string;
};

export type Listing = ListingSeed & {
  /** Where the seller is paid. */
  seller: string;
  /** Payment key hash of the seller's agent: the only key that can claim. */
  claimKey: string;
  /** Somebody's session is running on the machine right now. */
  inUse: boolean;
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

type Row = {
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
  price_per_minute: number;
  max_minutes: number;
  seller: string;
  claim_key: string;
  online: number;
  description: string;
  in_use: number;
};

const fromRow = (row: Row): Listing => ({
  id: row.id,
  title: row.title,
  gpu: row.gpu,
  vramGb: row.vram_gb,
  cpu: row.cpu,
  ramGb: row.ram_gb,
  os: row.os,
  city: row.city,
  country: row.country,
  games: JSON.parse(row.games) as string[],
  pricePerMinute: row.price_per_minute,
  maxMinutes: row.max_minutes,
  online: row.online === 1,
  description: row.description,
  seller: row.seller,
  claimKey: row.claim_key,
  inUse: row.in_use === 1,
});

/**
 * Write the seed listings, replacing any with the same id, all owned by the
 * one demo seller of the deployment.
 */
export function seedListings(
  db: Db,
  seeds: ListingSeed[],
  parties: { seller: string; claimKey: string },
): void {
  const upsert = db.prepare(`
    INSERT INTO listings VALUES (
      @id, @title, @gpu, @vramGb, @cpu, @ramGb, @os, @city, @country, @games,
      @pricePerMinute, @maxMinutes, @seller, @claimKey, @online, @description
    )
    ON CONFLICT (id) DO UPDATE SET
      title = excluded.title, gpu = excluded.gpu, vram_gb = excluded.vram_gb,
      cpu = excluded.cpu, ram_gb = excluded.ram_gb, os = excluded.os,
      city = excluded.city, country = excluded.country, games = excluded.games,
      price_per_minute = excluded.price_per_minute, max_minutes = excluded.max_minutes,
      seller = excluded.seller, claim_key = excluded.claim_key,
      online = excluded.online, description = excluded.description
  `);
  db.transaction(() => {
    for (const seed of seeds) {
      upsert.run({
        ...seed,
        games: JSON.stringify(seed.games),
        online: seed.online ? 1 : 0,
        ...parties,
      });
    }
  })();
}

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

/** The listings that pass every filter that is set, cheapest first. */
export function listListings(db: Db, filters: ListingFilters, now = Date.now()): Listing[] {
  const where: string[] = [];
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
    .prepare(
      `${SELECT_LISTING} ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY price_per_minute, id`,
    )
    .all(...values) as Row[];
  return rows.map(fromRow);
}

export function getListing(db: Db, id: string, now = Date.now()): Listing | undefined {
  const row = db.prepare(`${SELECT_LISTING} WHERE id = ?`).get(now, id) as Row | undefined;
  return row && fromRow(row);
}

/** What the filters can be set to: only values some listing has. */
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
  const { maxPrice } = db
    .prepare("SELECT COALESCE(MAX(price_per_minute), 0) AS maxPrice FROM listings")
    .get() as { maxPrice: number };
  return {
    gpus: column("SELECT DISTINCT gpu AS value FROM listings"),
    locations: column("SELECT DISTINCT country AS value FROM listings"),
    games: column("SELECT DISTINCT value FROM listings, json_each(listings.games)"),
    maxPrice,
  };
}
