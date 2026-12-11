import { describe, expect, it } from "vitest";

import { openDb } from "./db";
import {
  filterOptions,
  getListing,
  listListings,
  seedListings,
  type ListingSeed,
} from "./listings";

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
  it("seeds each listing with the seller and claim key of the deployment", () => {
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

  it("re-seeding updates a listing instead of duplicating it", () => {
    const db = board();
    seedListings(db, [seed({ pricePerMinute: 150_000 })], parties);
    expect(getListing(db, "t4")?.pricePerMinute).toBe(150_000);
    expect(listListings(db, {})).toHaveLength(2);
  });

  it("knows no listing under an unknown id", () => {
    expect(getListing(board(), "nope")).toBeUndefined();
  });
});
