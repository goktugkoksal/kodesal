import Link from "next/link";

import { totals } from "@/server/stats";
import { store } from "@/server/store";
import { REPO } from "@/shared/links";
import { explorerAddress, shorten } from "@/shared/units";

/** A count with its noun: "1 session", "12 sessions". */
const count = (n: number, one: string, many: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/**
 * The foot of every page: what the site runs on, in figures read from the
 * deployment record and the database (one that is not known is left out, not
 * made up), then where everything is, then the credits.
 */
export function Footer() {
  const { db, config } = store();
  const { network, deployment } = config;
  const { sessions, minutes } = totals(db);
  return (
    <footer className="foot">
      <div className="foot-line chroma" />
      <div className="foot-live">
        <ul className="foot-in">
          <li className="net">
            <span className="dot" aria-hidden="true" />
            {network}
          </li>
          {deployment && (
            <li>
              <a href={explorerAddress(network, deployment.escrow.address)} target="_blank" rel="noreferrer">
                Escrow {shorten(deployment.escrow.address, 12, 3)} ↗
              </a>
            </li>
          )}
          {sessions > 0 && <li>{count(sessions, "session", "sessions")} settled</li>}
          {minutes > 0 && <li>{count(minutes, "minute", "minutes")} billed on-chain</li>}
          {deployment && <li>{deployment.feeBps / 100}% protocol fee</li>}
        </ul>
      </div>
      <div className="foot-in foot-map">
        <div className="foot-brand">
          <span className="wordmark">PLAYMETER</span>
          <span className="motto">Play by the minute.</span>
          <p>
            Rent idle gaming PCs, pay per minute through a Cardano escrow. Your ADA comes back if a
            session never settles.
          </p>
        </div>
        <nav aria-label="Play">
          <h2>Play</h2>
          <Link href="/marketplace">Marketplace</Link>
          <Link href="/sessions">My sessions</Link>
          <Link href="/#billing">How billing works</Link>
        </nav>
        <nav aria-label="Earn">
          <h2>Earn</h2>
          <Link href="/sell">Become a seller</Link>
          <a href={`${REPO}#become-a-seller`} target="_blank" rel="noreferrer">
            Seller setup (Windows) ↗
          </a>
          <Link href="/#sellers">Fees</Link>
        </nav>
        <nav aria-label="Build">
          <h2>Build</h2>
          <a href={REPO} target="_blank" rel="noreferrer">
            GitHub repo ↗
          </a>
          <a href={`${REPO}/blob/main/on-chain/validators/escrow.ak`} target="_blank" rel="noreferrer">
            Smart contract (Aiken) ↗
          </a>
          <a href={`${REPO}#preprod-deployment`} target="_blank" rel="noreferrer">
            Preprod deployment ↗
          </a>
        </nav>
      </div>
      <div className="foot-end">
        <div className="foot-in foot-credits">
          {network !== "mainnet" && (
            <p>
              <span className="cap">{network}</span> testnet: test ADA has no value. Built for Cardano DevX Hackathon
              2026.
            </p>
          )}
          <p>
            Streaming by MoonlightWeb (GPL-3.0) · 3D case adapted from PC Anatomy (MIT) · Built with cardano-init,
            contracts-library, Aiken, MeshJS · Share image generated with Google Gemini · © 2026 PlayMeter
          </p>
        </div>
      </div>
    </footer>
  );
}
