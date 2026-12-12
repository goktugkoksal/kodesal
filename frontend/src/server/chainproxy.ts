// What the chain proxy (/api/chain) lets through to the provider. The site is
// public and the provider key is one for everyone, so the proxy is not a
// general Blockfrost endpoint: it forwards the requests the pages and the
// agents make, and nothing else.

const ADDRESS = "(?:addr|addr_test|stake|stake_test)1[0-9a-z]{20,200}";
const HASH28 = "[0-9a-f]{56}";
const HASH32 = "[0-9a-f]{64}";

/** The reads the Mesh provider and the agent make; everything else is refused. */
const READS = [
  `addresses/${ADDRESS}`, // an address's balance (the agent's own)
  `addresses/${ADDRESS}/utxos`, // a wallet's or the escrow script's UTxOs
  `addresses/${ADDRESS}/utxos/${HASH28}[0-9a-f]{0,64}`, // ... holding one asset (the settings token)
  `txs/${HASH32}`, // whether a transaction is in a block
  `txs/${HASH32}/utxos`, // a lock's outputs, and what spent them
  `scripts/${HASH28}`, // a reference script's kind, its CBOR or JSON
  `scripts/${HASH28}/(?:cbor|json)`,
  "epochs/(?:latest|[0-9]{1,6})/parameters", // protocol parameters, for fees
  "blocks/latest",
  "genesis",
].map((pattern) => new RegExp(`^${pattern}$`));

/** The writes a wallet transaction needs: submit it, and price its scripts first. */
const WRITES = new Set(["tx/submit", "utils/txs/evaluate", "utils/txs/evaluate/utxos"]);

/** Paging is the only thing a query may say. */
const QUERY: Record<string, RegExp> = { page: /^[0-9]{1,6}$/, count: /^[0-9]{1,3}$/, order: /^(?:asc|desc)$/ };

/** The largest body forwarded: a transaction is 16 kB at most, in hex and with its inputs a few times that. */
export const MAX_CHAIN_REQUEST_BYTES = 256 * 1024;
/** The largest answer passed back; a page of UTxOs with their datums is far below it. */
export const MAX_CHAIN_RESPONSE_BYTES = 2 * 1024 * 1024;
export const CHAIN_TIMEOUT_MS = 20_000;

export type Forwardable = { ok: true; path: string; search: string } | { ok: false; status: number; error: string };

/** Whether a request may go to the provider, and as what. */
export function forwardable(method: string, segments: string[], query: URLSearchParams): Forwardable {
  const path = segments.join("/");
  if (path.length > 400) return { ok: false, status: 400, error: "Not a provider path" };
  if (method === "POST") {
    return WRITES.has(path) ? { ok: true, path, search: "" } : { ok: false, status: 403, error: "This path is read-only here" };
  }
  if (method !== "GET" || !READS.some((read) => read.test(path))) {
    return { ok: false, status: 403, error: "This provider path is not served here" };
  }
  const kept = new URLSearchParams();
  for (const [name, pattern] of Object.entries(QUERY)) {
    const value = query.get(name);
    if (value !== null && pattern.test(value)) kept.set(name, value);
  }
  const search = kept.toString();
  return { ok: true, path, search: search === "" ? "" : `?${search}` };
}

/**
 * The body of an answer, read no further than `limit` bytes; undefined when
 * it is longer than that.
 */
export async function cappedBody(answer: Response, limit = MAX_CHAIN_RESPONSE_BYTES): Promise<Uint8Array<ArrayBuffer> | undefined> {
  const declared = Number(answer.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > limit) return undefined;
  if (answer.body === null) return new Uint8Array();
  const reader = answer.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
