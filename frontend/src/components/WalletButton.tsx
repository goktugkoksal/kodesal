"use client";

import { useEffect, useRef, useState } from "react";

import { useWallet } from "@/client/wallet";
import { shorten } from "@/shared/units";

export function WalletButton({ network }: { network: string }) {
  const { installed, address, connecting, error, connect, disconnect } = useWallet();
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !menu.current?.contains(event.target as Node)) {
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
            <span className="wide-only">{shorten(address, 9, 4)}</span>
            <span className="narrow-only">…{address.slice(-4)}</span>
          </>
        ) : connecting ? (
          "Connecting"
        ) : (
          <span>
            Connect<span className="wide-only"> wallet</span>
          </span>
        )}
      </button>
      {open && (
        <div className="wallet-menu" role="dialog" aria-label="Wallet">
          {address ? (
            <>
              <p className="wallet-address mono">{address}</p>
              <button
                type="button"
                className="btn wide"
                onClick={() => {
                  disconnect();
                  setOpen(false);
                }}
              >
                Disconnect
              </button>
            </>
          ) : installed === undefined ? (
            <p>Looking for wallets</p>
          ) : installed.length === 0 ? (
            <p>
              No Cardano wallet found in this browser. Install one, such as Lace or Eternl, switch
              it to {network}, then reload this page.
            </p>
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
