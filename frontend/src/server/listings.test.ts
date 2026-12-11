import { describe, expect, it } from "vitest";

import { openDb } from "./db";
import { seedListings, type ListingSeed } from "./fixtures";
import { filterOptions, getListing, isOpen, listListings } from "./listings";

const parties = { seller: "addr_test1seller", claimKey: "ab".repeat(28) };

const seed = (over: Partial<ListingSeed>): ListingSeed => ({
  id: "t4",
  title: "T4 cloud station",
  gpu: "NVIDIA Tesla T4",
  vramGb: 16,
  cpu: "4 vCPU",
  ramGb: 16,
  os: "Windows Server 2022",
  city: "Stockholm",
  country: "Sweden",
  games: ["Counter-Strike 2", "Rocket League"],
  pricePerMinute: 200_000,
  maxMinutes: 180,
  online: true,
  description: "",
  ...over,
});

function board() {
  const db = openDb(":memory:");
  seedListings(
    db,
    [
      seed({}),
      seed({
        id: "4090",
        title: "Living-room rig",
        gpu: "NVIDIA RTX 4090",
        city: "Istanbul",
        country: "Türkiye",
        games: ["Cyberpunk 2077"],
        pricePerMinute: 600_000,
      }),
    ],
    parties,
  );
  return db;
}

const ids = (listings: { id: string }[]) => listings.map((l) => l.id);

describe("listings", () => {
  it("carries who is paid and which agent claims", () => {
    const listing = getListing(board(), "t4");
    expect(listing).toMatchObject({
      id: "t4",
      seller: parties.seller,
      claimKey: parties.claimKey,
      games: ["Counter-Strike 2", "Rocket League"],
      pricePerMinute: 200_000,
      online: true,
    });
  });

  it("lists everything, cheapest first, when no filter is set", () => {
    expect(ids(listListings(board(), {}))).toEqual(["t4", "4090"]);
  });

  it("filters by GPU", () => {
    expect(ids(listListings(board(), { gpu: "NVIDIA RTX 4090" }))).toEqual(["4090"]);
  });

  it("filters by country", () => {
    expect(ids(listListings(board(), { location: "Sweden" }))).toEqual(["t4"]);
  });

  it("filters by a price ceiling, inclusive", () => {
    expect(ids(listListings(board(), { maxPrice: 200_000 }))).toEqual(["t4"]);
    expect(ids(listListings(board(), { maxPrice: 199_999 }))).toEqual([]);
  });

  it("filters by an installed game", () => {
    expect(ids(listListings(board(), { game: "Cyberpunk 2077" }))).toEqual(["4090"]);
    expect(ids(listListings(board(), { game: "Cyber" }))).toEqual([]);
  });

  it("combines filters", () => {
    expect(
      ids(listListings(board(), { location: "Sweden", game: "Rocket League", maxPrice: 300_000 })),
    ).toEqual(["t4"]);
    expect(ids(listListings(board(), { location: "Sweden", gpu: "NVIDIA RTX 4090" }))).toEqual([]);
  });

  it("offers the values that exist as filter options", () => {
    expect(filterOptions(board())).toEqual({
      gpus: ["NVIDIA RTX 4090", "NVIDIA Tesla T4"],
      locations: ["Sweden", "Türkiye"],
      games: ["Counter-Strike 2", "Cyberpunk 2077", "Rocket League"],
      maxPrice: 600_000,
    });
  });

  it("is open all day when its hours start and end at the same minute", () => {
    expect(isOpen(0, 0, Date.UTC(2026, 11, 12, 3, 0))).toBe(true);
    expect(isOpen(600, 600, Date.UTC(2026, 11, 12, 23, 59))).toBe(true);
  });

  it("is open from its first minute up to, not including, its last", () => {
    const at = (hour: number, minute: number) => Date.UTC(2026, 11, 12, hour, minute);
    expect(isOpen(540, 1020, at(8, 59))).toBe(false);
    expect(isOpen(540, 1020, at(9, 0))).toBe(true);
    expect(isOpen(540, 1020, at(16, 59))).toBe(true);
    expect(isOpen(540, 1020, at(17, 0))).toBe(false);
  });

  it("can be open across midnight", () => {
    const at = (hour: number, minute: number) => Date.UTC(2026, 11, 12, hour, minute);
    expect(isOpen(1320, 120, at(23, 0))).toBe(true);
    expect(isOpen(1320, 120, at(1, 59))).toBe(true);
    expect(isOpen(1320, 120, at(2, 0))).toBe(false);
    expect(isOpen(1320, 120, at(12, 0))).toBe(false);
  });

  it("knows no listing under an unknown id", () => {
    expect(getListing(board(), "nope")).toBeUndefined();
  });
});
