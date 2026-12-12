import { RATING_TAGS } from "kodesal-off-chain";
import { describe, expect, it } from "vitest";

import { monthOf, ratingLine, sellerLine, TAG_LABELS, waitText } from "./reputation";

const DEC_2026 = Date.UTC(2026, 11, 12, 9);

describe("a seller's line on a card", () => {
  it("reads rating, players and the month they started", () => {
    expect(sellerLine({ rating: 4.83, ratings: 23, players: 31, since: DEC_2026 })).toBe(
      "★ 4.8 (23) · 31 players · seller since Dec 2026",
    );
  });

  it("leaves out what is zero or not known", () => {
    expect(sellerLine({ rating: 5, ratings: 1, players: 0, since: null })).toBe("★ 5.0 (1)");
    expect(sellerLine({ rating: null, ratings: 0, players: 1, since: DEC_2026 })).toBe(
      "New seller · 1 player · seller since Dec 2026",
    );
    expect(sellerLine({ rating: null, ratings: 0, players: 0, since: null })).toBe("New seller");
  });
});

describe("a seller's rating", () => {
  it("says how many paid sessions it is from", () => {
    expect(ratingLine({ rating: 4.75, ratings: 23 })).toBe("★ 4.8 · 23 ratings from paid sessions");
    expect(ratingLine({ rating: 3, ratings: 1 })).toBe("★ 3.0 · 1 rating from paid sessions");
  });

  it("says so when there is none yet", () => {
    expect(ratingLine({ rating: null, ratings: 0 })).toBe("New seller · no ratings yet");
  });
});

describe("how things read", () => {
  it("a month is the same for every visitor", () => {
    expect(monthOf(Date.UTC(2026, 11, 31, 23, 59))).toBe("Dec 2026");
  });

  it("a wait is in seconds, then minutes", () => {
    expect(waitText(41_600)).toBe("42 s");
    expect(waitText(80_000)).toBe("1 min 20 s");
    expect(waitText(120_000)).toBe("2 min");
  });
});

describe("a rating's tags", () => {
  it("each have a name, in the order they are signed in", () => {
    expect(Object.keys(TAG_LABELS)).toEqual([...RATING_TAGS]);
  });
});
