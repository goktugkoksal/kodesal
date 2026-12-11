import type { Db } from "./db";

// Listings for tests, written straight into the database: each one with a
// seller bound, as after onboarding. In the running marketplace listings only
// come from agents and sellers (see sellers.ts).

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
  pricePerMinute: number;
  maxMinutes: number;
  /** Whether its agent counts as heard from, whatever the time. */
  online: boolean;
  description: string;
};

export function seedListings(
  db: Db,
  seeds: ListingSeed[],
  parties: { seller: string; claimKey: string },
): void {
  const insert = db.prepare(`
    INSERT INTO listings (
      id, title, gpu, vram_gb, cpu, ram_gb, os, city, country, games, price_per_minute,
      max_minutes, seller, claim_key, description, last_seen_at, bound_at
    ) VALUES (
      @id, @title, @gpu, @vramGb, @cpu, @ramGb, @os, @city, @country, @games, @pricePerMinute,
      @maxMinutes, @seller, @claimKey, @description, @lastSeenAt, 1
    )
  `);
  for (const seed of seeds) {
    insert.run({
      ...seed,
      games: JSON.stringify(seed.games),
      online: undefined,
      lastSeenAt: seed.online ? Number.MAX_SAFE_INTEGER : null,
      ...parties,
    });
  }
}
