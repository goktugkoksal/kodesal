import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";

import { openDb } from "./db";
import { getListing, listListings } from "./listings";

let directory: string | undefined;
afterEach(() => {
  if (directory !== undefined) rmSync(directory, { recursive: true, force: true });
});

describe("a database of the first version", () => {
  /** As it was when listings were written by hand, with one of them and a session on it. */
  function old(): string {
    directory = mkdtempSync(join(tmpdir(), "cafe-db-"));
    const path = join(directory, "cafe.sqlite");
    const db = new Database(path);
    db.exec(`
      CREATE TABLE listings (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, gpu TEXT NOT NULL, vram_gb INTEGER NOT NULL,
        cpu TEXT NOT NULL, ram_gb INTEGER NOT NULL, os TEXT NOT NULL, city TEXT NOT NULL,
        country TEXT NOT NULL, games TEXT NOT NULL, price_per_minute INTEGER NOT NULL,
        max_minutes INTEGER NOT NULL, seller TEXT NOT NULL, claim_key TEXT NOT NULL,
        online INTEGER NOT NULL, description TEXT NOT NULL
      );
      INSERT INTO listings VALUES (
        'aws-t4-stockholm', 'T4 cloud station', 'NVIDIA Tesla T4', 16, 'Xeon', 16, 'Windows',
        'Stockholm', 'Sweden', '["Rocket League"]', 200000, 180, 'addr_test1seller', '${"ab".repeat(28)}',
        1, 'written by hand'
      );
    `);
    db.close();
    return path;
  }

  it("opens, and keeps its listing without the fixed online flag: offline and not on offer", () => {
    const db = openDb(old());
    expect(getListing(db, "aws-t4-stockholm", Date.now())).toMatchObject({
      id: "aws-t4-stockholm",
      claimKey: "ab".repeat(28),
      seller: null,
      online: false,
      steam: [],
    });
    expect(listListings(db, {})).toEqual([]);
    db.close();
  });

  it("opens a second time without changing anything", () => {
    const path = old();
    openDb(path).close();
    const db = openDb(path);
    expect(getListing(db, "aws-t4-stockholm")?.games).toEqual(["Rocket League"]);
    db.close();
  });
});
