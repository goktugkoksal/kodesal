import { BlockfrostProvider, BrowserWallet, type NetworkInput } from "@meshsdk/core";

import { EscrowContract } from "./escrow.js";

// What a web app needs on top of the contracts. In the page: the buyer's
// CIP-30 wallet, and a provider that goes through the page's own server so the
// provider key stays there. On the server: a way to read escrows. Safe to
// import in Node: nothing here touches `window` until it is called.

export type InstalledWallet = {
  /** The key the wallet is injected under; pass it to `connectBrowserWallet`. */
  id: string;
  name: string;
  /** A data URL. */
  icon: string;
};

/** The CIP-30 wallets injected into this page; none outside a browser. */
export function installedWallets(): InstalledWallet[] {
  if ((globalThis as { window?: unknown }).window === undefined) return [];
  return BrowserWallet.getInstalledWallets().map(({ id, name, icon }) => ({ id, name, icon }));
}

/** Ask a wallet for access. The wallet shows its own prompt the first time. */
export function connectBrowserWallet(id: string): Promise<BrowserWallet> {
  return BrowserWallet.enable(id);
}

/**
 * An EscrowContract for a page: transactions are signed by `wallet` and chain
 * access goes to `provider`, the URL of a Blockfrost-compatible endpoint. That
 * is usually a path on the page's own origin ("/api/chain") behind which the
 * server adds the provider key.
 */
export function browserEscrow(options: {
  wallet: BrowserWallet;
  provider: string;
  network: NetworkInput;
  settingsPolicyId: string;
}): EscrowContract {
  const { wallet, provider, network, settingsPolicyId } = options;
  return new EscrowContract({
    provider: new BlockfrostProvider(provider),
    network,
    wallet,
    settingsPolicyId,
  });
}

/**
 * An EscrowContract that only reads: for a server that looks escrows up and
 * holds no key. `provider` is a Blockfrost project id, or the URL of a
 * Blockfrost-compatible endpoint. Its transaction methods fail.
 */
export function escrowReader(options: {
  provider: string;
  network: NetworkInput;
  settingsPolicyId: string;
}): EscrowContract {
  const { provider, network, settingsPolicyId } = options;
  return new EscrowContract({
    provider: new BlockfrostProvider(provider),
    network,
    wallet: undefined as never,
    settingsPolicyId,
  });
}
