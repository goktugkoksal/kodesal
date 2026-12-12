import type { Network } from "@/server/config";

import { loadLibrary, type ConnectedWallet } from "./wallet";

/** What a refund is doing, for the button that started it. */
export type RefundStep = "building" | "signing" | "submitting";

/**
 * Take a whole lock back once its deadline has passed. Any wallet may submit
 * this: the contract sends the ADA to the buyer the escrow names, whoever
 * signs. Resolves to the refund's transaction hash; throws, with nothing
 * moved, when the contract no longer holds the lock or the wallet declines.
 */
export async function refundLock(
  options: { wallet: ConnectedWallet; network: Network; settingsPolicyId: string; lockTxHash: string },
  step: (now: RefundStep) => void,
): Promise<string> {
  const { wallet, network, settingsPolicyId, lockTxHash } = options;
  step("building");
  const { browserEscrow } = await loadLibrary();
  const contract = browserEscrow({ wallet, provider: "/api/chain", network, settingsPolicyId });
  const escrow = await contract.getEscrowUtxo(lockTxHash);
  if (escrow === undefined) {
    throw new Error("The contract no longer holds this lock: it has already been paid out or returned.");
  }
  const built = await contract.refund(escrow);
  step("signing");
  await built.sign();
  step("submitting");
  await built.submit();
  return built.txHash;
}
