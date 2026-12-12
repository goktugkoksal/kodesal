import { escrowReader, lovelaceOf, type EscrowDatum } from "kodesal-off-chain";

/** An unspent escrow, as the chain holds it. */
export type EscrowOnChain = {
  outputIndex: number;
  lovelace: bigint;
  datum: EscrowDatum;
};

/** What the backend asks the chain. */
export type ChainReader = {
  /**
   * The unspent escrow output of a lock transaction, if one was found. None
   * found proves nothing: the lookup answers the same when it fails.
   */
  findEscrow(lockTxHash: string): Promise<EscrowOnChain | undefined>;
  /**
   * The transaction that spent an output of a lock transaction; undefined
   * when the chain says the output is unspent. Throws whenever the chain did
   * not say either, so that not knowing is never taken for an answer.
   */
  findSpend(lockTxHash: string, outputIndex: number): Promise<string | undefined>;
  /**
   * Every escrow the contract holds right now whose datum can be read, each
   * with the lock transaction it is an output of. Throws when the chain
   * cannot be read.
   */
  escrows(): Promise<(EscrowOnChain & { lockTxHash: string })[]>;
};

type Fetcher = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>;

const TX_HASH = /^[0-9a-f]{64}$/;
const SPEND_TIMEOUT_MS = 15_000;

/**
 * `findSpend` over a Blockfrost-compatible API: the outputs of a transaction
 * each carry `consumed_by_tx`, the hash of the transaction that spent them or
 * null. Anything but one of those two, for exactly this output, is an error.
 */
export function spendReader(
  upstream: { url: string; headers: Record<string, string> },
  fetcher: Fetcher = fetch,
): ChainReader["findSpend"] {
  const unknown = (why: string) => new Error(`The chain provider did not say whether the escrow is spent: ${why}`);
  return async (lockTxHash, outputIndex) => {
    let response: Response;
    let answer: unknown;
    try {
      response = await fetcher(`${upstream.url}/txs/${lockTxHash}/utxos`, {
        headers: upstream.headers,
        signal: AbortSignal.timeout(SPEND_TIMEOUT_MS),
      });
      answer = response.ok ? await response.json() : undefined;
    } catch (error) {
      throw unknown((error as Error).name === "TimeoutError" ? "no answer in time" : "no readable answer");
    }
    if (!response.ok) throw unknown(`it answered ${response.status}`);
    const { hash, outputs } = (answer ?? {}) as { hash?: unknown; outputs?: unknown };
    if (hash !== lockTxHash || !Array.isArray(outputs)) throw unknown("the answer is not this transaction's outputs");
    const output = (outputs as { output_index?: unknown; consumed_by_tx?: unknown }[]).find(
      (one) => one?.output_index === outputIndex,
    );
    if (output === undefined) throw unknown("the escrow's output is not in the answer");
    const spender = output.consumed_by_tx;
    if (spender === null) return undefined;
    if (typeof spender === "string" && TX_HASH.test(spender)) return spender;
    throw unknown("the answer does not name a spending transaction or the lack of one");
  };
}

/**
 * Read escrows of the deployed script. `provider` is a Blockfrost project id,
 * or the URL of a Blockfrost-compatible endpoint.
 */
export function chainReader(options: {
  provider: string;
  /** The same API for plain requests: its address and the headers it wants. */
  upstream: { url: string; headers: Record<string, string> };
  network: "preprod" | "preview" | "mainnet";
  settingsPolicyId: string;
}): ChainReader {
  const contract = escrowReader(options);
  return {
    findSpend: spendReader(options.upstream),
    async escrows() {
      const found: (EscrowOnChain & { lockTxHash: string })[] = [];
      for (const utxo of await contract.getEscrowUtxos()) {
        try {
          found.push({
            lockTxHash: utxo.input.txHash,
            outputIndex: utxo.input.outputIndex,
            lovelace: lovelaceOf(utxo),
            datum: contract.readDatum(utxo),
          });
        } catch {
          // Anyone can send anything to the script's address: not an escrow.
        }
      }
      return found;
    },
    async findEscrow(lockTxHash) {
      const utxo = await contract.getEscrowUtxo(lockTxHash);
      if (utxo === undefined) return undefined;
      return {
        outputIndex: utxo.input.outputIndex,
        lovelace: lovelaceOf(utxo),
        datum: contract.readDatum(utxo),
      };
    },
  };
}
