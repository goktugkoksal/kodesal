import { describe, expect, it } from "vitest";

import { spendChecker, spendReader } from "./chain";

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

// The session that stayed "Settling": its lock was spent by a confirmed claim,
// and the provider still said consumed_by_tx: null for both of its outputs.
const EXAMPLE_LOCK = "56d84631a42f2ffb0ec11695ca9ee9436af97fe64d29f510464eb5918aee87d5";
const EXAMPLE_CLAIM = "f30942346c341b14898eedad281d18c2d2ea75016b2dd089dede252f586df0dc";
const SCRIPT_ADDRESS = "addr_test1wzescrow";

/** A provider that answers by path; a path it has no answer for is 404, like a transaction not in a block. */
function providerOf(answers: Record<string, unknown>) {
  const asked: string[] = [];
  const fetcher = async (url: string) => {
    const path = url.slice(upstream.url.length);
    asked.push(path);
    return path in answers
      ? new Response(JSON.stringify(answers[path]), { status: 200 })
      : new Response(JSON.stringify({ status_code: 404, error: "Not Found" }), { status: 404 });
  };
  return { asked, findSpend: spendReader(upstream, fetcher), spends: spendChecker(upstream, fetcher) };
}

const lockUtxos = {
  hash: EXAMPLE_LOCK,
  inputs: [{ address: "addr_test1buyer", tx_hash: "aa".repeat(32), output_index: 1, collateral: false, reference: false }],
  outputs: [
    { address: SCRIPT_ADDRESS, output_index: 0, consumed_by_tx: null },
    { address: "addr_test1buyer", output_index: 1, consumed_by_tx: null },
  ],
};
const claimTx = { hash: EXAMPLE_CLAIM, block: "b1".repeat(32), block_height: 4_100_200, valid_contract: true };
const claimUtxos = (inputs: unknown[]) => ({ hash: EXAMPLE_CLAIM, inputs, outputs: [] });
const escrowInput = { address: SCRIPT_ADDRESS, tx_hash: EXAMPLE_LOCK, output_index: 0, collateral: false, reference: false };
const feeInput = { address: "addr_test1agent", tx_hash: "ab".repeat(32), output_index: 0, collateral: false, reference: false };

describe("whether a named transaction spent an escrow", () => {
  it("is so for the example: the provider names no spender, the claim shows it spent", async () => {
    const chain = providerOf({
      [`/txs/${EXAMPLE_LOCK}/utxos`]: lockUtxos,
      [`/txs/${EXAMPLE_CLAIM}`]: claimTx,
      [`/txs/${EXAMPLE_CLAIM}/utxos`]: claimUtxos([feeInput, escrowInput]),
    });
    expect(await chain.findSpend(EXAMPLE_LOCK, 0)).toBeUndefined();
    expect(await chain.spends(EXAMPLE_CLAIM, EXAMPLE_LOCK, 0)).toBe(true);
    expect(chain.asked).toEqual([`/txs/${EXAMPLE_LOCK}/utxos`, `/txs/${EXAMPLE_CLAIM}`, `/txs/${EXAMPLE_CLAIM}/utxos`]);
  });

  it("is not so while the transaction is not in a block", async () => {
    const chain = providerOf({});
    expect(await chain.spends(EXAMPLE_CLAIM, EXAMPLE_LOCK, 0)).toBe(false);
    expect(chain.asked).toEqual([`/txs/${EXAMPLE_CLAIM}`]);
  });

  it("is not so for another output of the lock, another lock, or the escrow as collateral or reference only", async () => {
    for (const input of [
      { ...escrowInput, output_index: 1 },
      { ...escrowInput, tx_hash: "cd".repeat(32) },
      { ...escrowInput, collateral: true },
      { ...escrowInput, reference: true },
    ]) {
      const chain = providerOf({ [`/txs/${EXAMPLE_CLAIM}`]: claimTx, [`/txs/${EXAMPLE_CLAIM}/utxos`]: claimUtxos([feeInput, input]) });
      expect(await chain.spends(EXAMPLE_CLAIM, EXAMPLE_LOCK, 0)).toBe(false);
    }
  });

  it("is not so for a transaction whose scripts failed: it spent its collateral, not its inputs", async () => {
    const chain = providerOf({
      [`/txs/${EXAMPLE_CLAIM}`]: { ...claimTx, valid_contract: false },
      [`/txs/${EXAMPLE_CLAIM}/utxos`]: claimUtxos([escrowInput]),
    });
    expect(await chain.spends(EXAMPLE_CLAIM, EXAMPLE_LOCK, 0)).toBe(false);
  });

  it("is not so for what is no transaction hash, and the provider is not asked", async () => {
    const chain = providerOf({});
    expect(await chain.spends("yes", EXAMPLE_LOCK, 0)).toBe(false);
    expect(chain.asked).toEqual([]);
  });

  it.each([
    ["the provider fails", { [`/txs/${EXAMPLE_CLAIM}`]: undefined }, 500],
    ["the answer is another transaction", { [`/txs/${EXAMPLE_CLAIM}`]: { ...claimTx, hash: "ee".repeat(32) } }, 200],
    ["the answer names no block", { [`/txs/${EXAMPLE_CLAIM}`]: { ...claimTx, block: null } }, 200],
    ["the inputs are missing", { [`/txs/${EXAMPLE_CLAIM}`]: claimTx, [`/txs/${EXAMPLE_CLAIM}/utxos`]: { hash: EXAMPLE_CLAIM } }, 200],
  ])("is unknown, not no, when %s", async (_why, answers, status) => {
    const fetcher = async (url: string) => {
      const path = url.slice(upstream.url.length);
      if (status !== 200) return new Response("{}", { status });
      return path in answers
        ? new Response(JSON.stringify((answers as Record<string, unknown>)[path]), { status: 200 })
        : new Response("{}", { status: 404 });
    };
    await expect(spendChecker(upstream, fetcher)(EXAMPLE_CLAIM, EXAMPLE_LOCK, 0)).rejects.toThrow(/chain provider/);
  });
});
