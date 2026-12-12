"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useWallet } from "@/client/wallet";
import { networkName } from "@/shared/identity";
import { explorerAddress, shorten } from "@/shared/units";

/** A balance in ADA to two decimals, with thousands separated. */
const balance = (lovelace: number) =>
  (lovelace / 1_000_000).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function WalletButton({ network }: { network: string }) {
  const { installed, address, profile, refresh, connecting, error, connect, disconnect } = useWallet();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const { handle, lovelace, machines } = profile;
  const menu = useRef<HTMLDivElement>(null);
  const modal = useRef<HTMLDivElement>(null);
  // No wallet in this browser: what to do about it is a dialog of its own in the middle of the page.
  const missing = open && !address && installed !== undefined && installed.length === 0;

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      const inside = menu.current?.contains(event.target as Node) || modal.current?.contains(event.target as Node);
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !inside) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  // What the menu shows is read again each time it opens.
  useEffect(() => {
    if (open) refresh();
    else setCopied(false);
  }, [open, refresh]);

  // Other parts of the page (the rent panel) can ask for the wallet list.
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener("cafe:choose-wallet", show);
    return () => window.removeEventListener("cafe:choose-wallet", show);
  }, []);

  return (
    <div className="wallet" ref={menu}>
      <button
        type="button"
        className={address ? "wallet-button cut" : "wallet-button connect cut"}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {address ? (
          <>
            <span className="dot on" aria-hidden="true" />
            <span className="visually-hidden">Wallet connected: </span>
            <span className="wide-only">{handle ? `$${handle}` : shorten(address, 9, 4)}</span>
            <span className="narrow-only">{handle ? `$${shorten(handle, 6, 0)}` : `…${address.slice(-4)}`}</span>
          </>
        ) : connecting ? (
          "Connecting"
        ) : (
          <span>
            Connect<span className="wide-only"> wallet</span>
          </span>
        )}
      </button>
      {missing &&
        createPortal(
          <div className="modal-backdrop">
            <div className="modal cut" ref={modal} role="dialog" aria-modal="true" aria-labelledby="no-wallet-title">
              <h2 id="no-wallet-title">No Cardano wallet found</h2>
              <p>
                PlayMeter needs a Cardano wallet extension in this browser. Install one of these, switch it to{" "}
                {networkName(network)}, then reload this page.
              </p>
              <div className="actions">
                <a className="btn primary" href="https://www.lace.io" target="_blank" rel="noreferrer">
                  Install Lace ↗
                </a>
                <a className="btn" href="https://eternl.io" target="_blank" rel="noreferrer">
                  Install Eternl ↗
                </a>
              </div>
              <div className="actions modal-foot">
                <button type="button" className="btn" onClick={() => window.location.reload()}>
                  Reload
                </button>
                <button type="button" className="btn" onClick={() => setOpen(false)}>
                  Close
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
      {open && !missing && (
        <div className="wallet-menu" role="dialog" aria-label="Wallet">
          {address ? (
            <>
              <p className="wallet-name" title={address}>
                {handle ? `$${handle}` : shorten(address, 12, 6)}
              </p>
              {lovelace !== undefined && (
                <p className="wallet-balance mono">
                  {balance(lovelace)} ADA · {networkName(network)}
                </p>
              )}
              <p className="wallet-badges">
                <span className="tag">Buyer</span>
                {machines !== undefined && machines > 0 && (
                  <span className="tag seller">
                    Seller · {machines} {machines === 1 ? "machine" : "machines"}
                  </span>
                )}
              </p>
              <nav className="wallet-links" aria-label="Wallet">
                <Link href="/sessions" onClick={() => setOpen(false)}>
                  My sessions
                </Link>
                {machines !== undefined && machines > 0 && (
                  <Link href="/machines/mine" onClick={() => setOpen(false)}>
                    My machines
                  </Link>
                )}
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(address).then(
                      () => setCopied(true),
                      () => undefined,
                    );
                  }}
                >
                  {copied ? "Address copied" : "Copy address"}
                </button>
                <a href={explorerAddress(network, address)} target="_blank" rel="noreferrer">
                  View on Cardanoscan ↗
                </a>
                <button
                  type="button"
                  onClick={() => {
                    disconnect();
                    setOpen(false);
                  }}
                >
                  Disconnect
                </button>
              </nav>
            </>
          ) : installed === undefined ? (
            <p>Looking for wallets</p>
          ) : (
            <ul className="wallet-list">
              {installed.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    disabled={connecting}
                    onClick={async () => {
                      await connect(item.id);
                      setOpen(false);
                    }}
                  >
                    <img src={item.icon} alt="" width={24} height={24} />
                    {item.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {error && <p className="problem">{error}</p>}
        </div>
      )}
      {!open && error && <p className="problem wallet-problem">{error}</p>}
    </div>
  );
}

/** Open the wallet list from anywhere on the page. */
export const chooseWallet = () => window.dispatchEvent(new Event("cafe:choose-wallet"));
