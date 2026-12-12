import { paymentKeyOf } from "kodesal-off-chain";

// Who an address belongs to. A wallet is told by its payment key hash: its
// addresses can differ in their staking part and are still the same wallet's.

const known = new Map<string, string>();

/**
 * What identifies the wallet of an address: its payment key hash, 56 hex
 * characters. An address that carries none (a script's, or text that is no
 * address) is only ever its own.
 */
export function walletId(address: string): string {
  let id = known.get(address);
  if (id === undefined) {
    id = paymentKeyOf(address) ?? address;
    if (known.size > 10_000) known.clear();
    known.set(address, id);
  }
  return id;
}

/** Whether two addresses are the same wallet's. */
export const sameWallet = (one: string, other: string) => walletId(one) === walletId(other);
