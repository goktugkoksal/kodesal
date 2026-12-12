import { beforeEach, describe, expect, it } from "vitest";

import { openDb, type Db } from "./db";
import { seedListings } from "./fixtures";
import { totals } from "./stats";

const hash = (byte: string) => byte.repeat(32);

let db: Db;
beforeEach(() => {
  db = openDb(":memory:");
  seedListings(
    db,
    [
      {
        id: "t4",
        title: "T4",
        gpu: "Tesla T4",
        vramGb: 16,
        cpu: "Xeon",
        ramGb: 16,
        os: "Windows",
        city: "Stockholm",
        country: "Sweden",
        games: [],
        pricePerMinute: 200_000,
        maxMinutes: 60,
        online: true,
        description: "",
      },
    ],
    { seller: "addr_test1seller", claimKey: "ab".repeat(28) },
  );
});

function session(lock: string, minutes: number[], buyer = "addr_test1buyer"): void {
  db.prepare(
    `INSERT INTO sessions VALUES (?, 0, 't4', ?, 'vk', 200000, 60, 12000000, 0, 'ended', 0, 0)`,
  ).run(lock, buyer);
  for (const minute of minutes) db.prepare("INSERT INTO receipts VALUES (?, ?, 'sig', 0)").run(lock, minute);
}

const event = (lock: string, kind: string, detail: string, at = 1) =>
  db.prepare("INSERT INTO session_events VALUES (?, ?, ?, ?)").run(lock, kind, detail, at);

describe("totals", () => {
  it("is nothing before any session", () => {
    expect(totals(db)).toEqual({ sessions: 0, minutes: 0 });
  });

  it("counts a session once its agent's claim is the transaction that spent the escrow", () => {
    session(hash("a1"), [1, 2, 3]);
    event(hash("a1"), "claimed", hash("c1"));
    event(hash("a1"), "settled-by", hash("c1"));
    session(hash("a2"), [1, 2, 3, 4, 5, 6, 7, 8]);
    // A claim built twice: the first never reached a block.
    event(hash("a2"), "claimed", hash("c2"), 1);
    event(hash("a2"), "claimed", hash("c3"), 2);
    event(hash("a2"), "settled-by", hash("c3"));
    expect(totals(db)).toEqual({ sessions: 2, minutes: 11 });
  });

  it("leaves out a session that is over but not seen spent", () => {
    session(hash("a1"), [1, 2]);
    event(hash("a1"), "claimed", hash("c1"));
    expect(totals(db)).toEqual({ sessions: 0, minutes: 0 });
  });

  it("leaves out an escrow that went back to the buyer in a refund", () => {
    session(hash("a1"), [1, 2]);
    event(hash("a1"), "claimed", hash("c1"));
    event(hash("a1"), "settled-by", hash("f1"));
    session(hash("a2"), []);
    event(hash("a2"), "settled-by", hash("f2"));
    expect(totals(db)).toEqual({ sessions: 0, minutes: 0 });
  });

  it("leaves out a seller's rental of their own machine", () => {
    session(hash("a1"), [1, 2, 3]);
    event(hash("a1"), "claimed", hash("c1"));
    event(hash("a1"), "settled-by", hash("c1"));
    session(hash("a2"), [1, 2, 3, 4, 5], "addr_test1seller");
    event(hash("a2"), "claimed", hash("c2"));
    event(hash("a2"), "settled-by", hash("c2"));
    expect(totals(db)).toEqual({ sessions: 1, minutes: 3 });
  });
});
