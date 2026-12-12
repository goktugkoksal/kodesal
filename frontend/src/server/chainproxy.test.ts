import { describe, expect, it } from "vitest";

import { cappedBody, forwardable } from "./chainproxy";

const ADDRESS = `addr_test1${"q".repeat(98)}`;
const TX = "5b".repeat(32);
const SCRIPT = "ab".repeat(28);
const none = new URLSearchParams();
const get = (path: string, query = none) => forwardable("GET", path.split("/"), query);
const post = (path: string) => forwardable("POST", path.split("/"), none);

describe("what the chain proxy forwards", () => {
  it("passes the reads the pages and the agents make", () => {
    const reads = [
      `addresses/${ADDRESS}`,
      `addresses/${ADDRESS}/utxos`,
      `addresses/${ADDRESS}/utxos/${SCRIPT}73657474696e6773`,
      `txs/${TX}`,
      `txs/${TX}/utxos`,
      `scripts/${SCRIPT}`,
      `scripts/${SCRIPT}/cbor`,
      "epochs/latest/parameters",
      "epochs/512/parameters",
      "blocks/latest",
      "genesis",
    ];
    for (const path of reads) expect(get(path), path).toEqual({ ok: true, path, search: "" });
  });

  it("refuses every other read of the provider", () => {
    const others = [
      "",
      "health",
      "metrics",
      "accounts/stake_test1abc",
      `addresses/${ADDRESS}/transactions`,
      `addresses/${ADDRESS}/total`,
      "assets",
      `assets/${SCRIPT}`,
      "blocks/latest/txs",
      "epochs/latest",
      "pools",
      "nutlink/x",
      "ipfs/gateway/x",
      `txs/${TX}/metadata`,
      `txs/${TX}/../../health`,
      "txs/%2e%2e/health",
      `TXS/${TX}`,
      `addresses/${ADDRESS}/utxos?x`,
    ];
    for (const path of others) expect(get(path), path).toMatchObject({ ok: false, status: 403 });
  });

  it("passes the three writes a wallet transaction needs and no other", () => {
    for (const path of ["tx/submit", "utils/txs/evaluate", "utils/txs/evaluate/utxos"]) {
      expect(post(path)).toEqual({ ok: true, path, search: "" });
    }
    for (const path of ["ipfs/add", "ipfs/pin/add/x", `txs/${TX}`, "genesis", "nutlink"]) {
      expect(post(path)).toMatchObject({ ok: false, status: 403 });
    }
  });

  it("serves no other method", () => {
    for (const method of ["PUT", "DELETE", "PATCH", "HEAD"]) {
      expect(forwardable(method, ["genesis"], none)).toMatchObject({ ok: false, status: 403 });
    }
  });

  it("keeps paging from the query and drops the rest", () => {
    const query = new URLSearchParams("page=2&count=100&order=desc&project_id=stolen&from=1");
    expect(get(`addresses/${ADDRESS}/utxos`, query)).toMatchObject({ search: "?page=2&count=100&order=desc" });
    const odd = new URLSearchParams("page=2%26x%3D1&count=100000&order=random");
    expect(get(`addresses/${ADDRESS}/utxos`, odd)).toMatchObject({ ok: true, search: "" });
  });
});

describe("the size of what the proxy passes back", () => {
  it("passes an answer within the limit", async () => {
    const bytes = await cappedBody(new Response("0123456789"), 10);
    expect(new TextDecoder().decode(bytes)).toBe("0123456789");
    expect(await cappedBody(new Response(null, { status: 204 }), 10)).toEqual(new Uint8Array());
  });

  it("drops one that is longer, whether or not it says so", async () => {
    expect(await cappedBody(new Response("0123456789a"), 10)).toBeUndefined();
    const declared = new Response("x", { headers: { "content-length": "11" } });
    expect(await cappedBody(declared, 10)).toBeUndefined();
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(4));
      },
    });
    expect(await cappedBody(new Response(stream), 10)).toBeUndefined();
  });
});
