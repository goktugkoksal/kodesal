import { escrowReader, lovelaceOf, type EscrowDatum } from "kodesal-off-chain";

/** An unspent escrow, as the chain holds it. */
export type EscrowOnChain = {
  outputIndex: number;
  lovelace: bigint;
  datum: EscrowDatum;
};

/** The one question the backend asks the chain. */
export type ChainReader = {
  /** The unspent escrow output of a lock transaction, if there is one. */
  findEscrow(lockTxHash: string): Promise<EscrowOnChain | undefined>;
};

/**
 * Read escrows of the deployed script. `provider` is a Blockfrost project id,
 * or the URL of a Blockfrost-compatible endpoint.
 */
export function chainReader(options: {
  provider: string;
  network: "preprod" | "preview" | "mainnet";
  settingsPolicyId: string;
}): ChainReader {
  const contract = escrowReader(options);
  return {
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
