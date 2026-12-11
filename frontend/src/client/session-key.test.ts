import { describe, expect, it } from "vitest";

import { storedSessions } from "./session-key";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

function storage(entries: Record<string, string>) {
  const keys = Object.keys(entries);
  return {
    length: keys.length,
    key: (index: number) => keys[index] ?? null,
    getItem: (name: string) => entries[name] ?? null,
  };
}

describe("the sessions this browser holds a key for", () => {
  it("lists each lock with the listing it was made for", () => {
    const found = storedSessions(
      storage({
        [`cafe.session.${HASH_A}`]: JSON.stringify({ publicKey: "p", secretKey: "s", listingId: "t4" }),
        "cafe.wallet": "lace",
        [`cafe.session.${HASH_B}`]: JSON.stringify({ publicKey: "p", secretKey: "s", listingId: "4090" }),
      }),
    );
    expect(found).toEqual([
      { lockTxHash: HASH_A, listingId: "t4" },
      { lockTxHash: HASH_B, listingId: "4090" },
    ]);
  });

  it("never hands out the secret key", () => {
    const found = storedSessions(
      storage({ [`cafe.session.${HASH_A}`]: JSON.stringify({ publicKey: "p", secretKey: "s3cret", listingId: "t4" }) }),
    );
    expect(JSON.stringify(found)).not.toContain("s3cret");
  });

  it("skips entries that are not a session key", () => {
    const found = storedSessions(
      storage({
        "cafe.session.not-a-hash": JSON.stringify({ listingId: "t4" }),
        [`cafe.session.${HASH_A}`]: "{broken",
        [`cafe.session.${HASH_B}`]: JSON.stringify({ publicKey: "p" }),
      }),
    );
    expect(found).toEqual([]);
  });
});
