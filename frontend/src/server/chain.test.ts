import { describe, expect, it } from "vitest";

import { spendReader } from "./chain";

const LOCK = "5b".repeat(32);
const CLAIM_TX = "c1".repeat(32);
const upstream = { url: "https://chain.example/api/v0", headers: { project_id: "k" } };

/** A provider that answers every request with `status` and `body`. */
function provider(status: number, body: unknown) {
  const asked: { url: string; headers: unknown }[] = [];
  const fetcher = async (url: string, init: { headers: Record<string, string> }) => {
    asked.push({ url, headers: init.headers });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  };
  return { asked, findSpend: spendReader(upstream, fetcher) };
}

const outputs = (consumedBy: unknown) => ({
  hash: LOCK,
  outputs: [
    { output_index: 0, consumed_by_tx: consumedBy },
    { output_index: 1, consumed_by_tx: "d2".repeat(32) },
  ],
});

describe("the transaction that spent an escrow", () => {
  it("is the one the provider names for that output", async () => {
    const chain = provider(200, outputs(CLAIM_TX));
    expect(await chain.findSpend(LOCK, 0)).toBe(CLAIM_TX);
    expect(chain.asked).toEqual([
      { url: `https://chain.example/api/v0/txs/${LOCK}/utxos`, headers: { project_id: "k" } },
    ]);
  });

  it("is none while the provider says the output is unspent", async () => {
    expect(await provider(200, outputs(null)).findSpend(LOCK, 0)).toBeUndefined();
  });

  it.each([
    ["the provider fails", 500, { error: "Internal Server Error" }],
    ["the provider is busy", 429, { error: "Too Many Requests" }],
    ["the provider does not know the lock transaction", 404, { error: "Not Found" }],
    ["the answer is empty", 200, ""],
    ["the answer is an empty object", 200, {}],
    ["the answer is an empty list", 200, []],
    ["the answer has no outputs", 200, { hash: LOCK, outputs: [] }],
    ["the answer lacks the escrow's output", 200, { hash: LOCK, outputs: [{ output_index: 1, consumed_by_tx: null }] }],
    ["the answer does not say whether the output is spent", 200, { hash: LOCK, outputs: [{ output_index: 0 }] }],
    ["what spent it is no transaction hash", 200, outputs("true")],
    ["the answer is about another transaction", 200, { ...outputs(CLAIM_TX), hash: "ee".repeat(32) }],
  ])("is unknown, not none, when %s", async (_why, status, body) => {
    await expect(provider(status, body).findSpend(LOCK, 0)).rejects.toThrow(/chain provider/);
  });

  it("is unknown when the provider cannot be reached or is too slow", async () => {
    const findSpend = spendReader(upstream, async () => {
      throw new DOMException("The operation timed out", "TimeoutError");
    });
    await expect(findSpend(LOCK, 0)).rejects.toThrow(/chain provider/);
  });
});
