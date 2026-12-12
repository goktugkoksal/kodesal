"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import type { InstalledWallet } from "kodesal-off-chain";

import { handleIn, lovelaceIn } from "@/shared/identity";

import { fetchMachines } from "./api";
import { guardNetwork, networkProblem } from "./network-guard";

// The buyer's CIP-30 wallet, shared by every page. The off-chain library (and
// the Mesh SDK under it) is loaded on first use, not with the page.

type Library = typeof import("kodesal-off-chain");
export type ConnectedWallet = Awaited<ReturnType<Library["connectBrowserWallet"]>>;

export const loadLibrary = (): Promise<Library> => import("kodesal-off-chain");

type WalletContext = {
  /** The wallets installed in this browser; undefined until looked up. */
  installed: InstalledWallet[] | undefined;
  wallet: ConnectedWallet | undefined;
  /** The connected wallet's change address, bech32. */
  address: string | undefined;
  /**
   * The payment key hash of that address: who the wallet is, whichever of
   * its addresses something names. What a machine's seller is compared with.
   */
  keyHash: string | undefined;
  /** What the wallet menu shows of it; each part undefined until it is known. */
  profile: WalletProfile;
  /** Read the balance, the handle and the machines again. */
  refresh(): void;
  connecting: boolean;
  error: string | undefined;
  /**
   * The wallet last picked is on another network than this site (on
   * mainnet, for a testnet site): it was not connected, or it was
   * disconnected when it switched, and the wallet dialog says how to switch.
   */
  wrongNetwork: "mainnet" | "testnet" | undefined;
  /** Forget it, to pick a wallet again. */
  clearWrongNetwork(): void;
  /** Resolves true once connected; false when the wallet refused or is unfit (the reason is in `error`). */
  connect(id: string): Promise<boolean>;
  disconnect(): void;
};

export type WalletProfile = {
  /** Lovelace. */
  lovelace?: number;
  /** The wallet's ADA Handle, without the "$". */
  handle?: string;
  /** How many machines on the marketplace pay this wallet. */
  machines?: number;
};

const Context = createContext<WalletContext | undefined>(undefined);
const REMEMBERED = "cafe.wallet";

export function WalletProvider({ network, children }: { network: string; children: ReactNode }) {
  const [installed, setInstalled] = useState<InstalledWallet[]>();
  const [wallet, setWallet] = useState<ConnectedWallet>();
  const [address, setAddress] = useState<string>();
  const [keyHash, setKeyHash] = useState<string>();
  const [profile, setProfile] = useState<WalletProfile>({});
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string>();
  const [wrongNetwork, setWrongNetwork] = useState<"mainnet" | "testnet">();

  /** A wallet found on the wrong network is let go at once: it never signs here. */
  const refuse = useCallback((problem: "mainnet" | "testnet") => {
    localStorage.removeItem(REMEMBERED);
    setWallet(undefined);
    setAddress(undefined);
    setKeyHash(undefined);
    setProfile({});
    setWrongNetwork(problem);
  }, []);

  const connect = useCallback(
    async (id: string) => {
      setConnecting(true);
      setError(undefined);
      try {
        const { connectBrowserWallet, paymentKeyOf } = await loadLibrary();
        const connected = await connectBrowserWallet(id);
        const problem = networkProblem(await connected.getNetworkId(), network);
        if (problem !== undefined) {
          refuse(problem);
          return false;
        }
        const own = await connected.getChangeAddress();
        setWrongNetwork(undefined);
        setAddress(own);
        setKeyHash(paymentKeyOf(own));
        setProfile({});
        // Every signature asks the wallet for its network again: it may have been switched since.
        setWallet(guardNetwork(connected, network, refuse));
        localStorage.setItem(REMEMBERED, id);
        return true;
      } catch (cause) {
        localStorage.removeItem(REMEMBERED);
        setError(cause instanceof Error ? cause.message : "The wallet refused the connection.");
        return false;
      } finally {
        setConnecting(false);
      }
    },
    [network, refuse],
  );

  const clearWrongNetwork = useCallback(() => setWrongNetwork(undefined), []);

  const disconnect = useCallback(() => {
    localStorage.removeItem(REMEMBERED);
    setWallet(undefined);
    setAddress(undefined);
    setKeyHash(undefined);
    setProfile({});
  }, []);

  // The balance and the handle come from the wallet itself, the machines from
  // the marketplace. Either can fail without the other: what is not known is
  // left out of the menu.
  const refresh = useCallback(() => {
    if (wallet === undefined || address === undefined) return;
    wallet.getBalance().then(
      (assets) => setProfile((known) => ({ ...known, lovelace: lovelaceIn(assets), handle: handleIn(assets) })),
      () => undefined,
    );
    fetchMachines(address).then(
      ({ machines }) => setProfile((known) => ({ ...known, machines: machines.length })),
      () => undefined,
    );
  }, [wallet, address]);

  useEffect(refresh, [refresh]);

  useEffect(() => {
    let cancelled = false;
    // Wallet extensions inject themselves shortly after the page loads.
    const timer = setTimeout(async () => {
      const { installedWallets } = await loadLibrary();
      if (cancelled) return;
      const found = installedWallets();
      setInstalled(found);
      const remembered = localStorage.getItem(REMEMBERED);
      if (remembered !== null && found.some((w) => w.id === remembered)) void connect(remembered);
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [connect]);

  const value = useMemo(
    () => ({
      installed,
      wallet,
      address,
      keyHash,
      profile,
      refresh,
      connecting,
      error,
      wrongNetwork,
      clearWrongNetwork,
      connect,
      disconnect,
    }),
    [installed, wallet, address, keyHash, profile, refresh, connecting, error, wrongNetwork, clearWrongNetwork, connect, disconnect],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useWallet(): WalletContext {
  const context = useContext(Context);
  if (context === undefined) throw new Error("useWallet needs a WalletProvider above it");
  return context;
}
