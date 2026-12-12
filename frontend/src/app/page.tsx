import Link from "next/link";
import { redirect } from "next/navigation";

import { LiveRefresh } from "@/components/LiveRefresh";
import { Hero3D } from "@/components/hero3d/Hero3D";
import { LiveMachine } from "@/components/Machine";
import { OldAnchors } from "@/components/OldAnchors";
import { listListings } from "@/server/listings";
import { store } from "@/server/store";
import { cheapestPerMinute, settlement } from "@/shared/money";
import { adaNumber, formatAda, perHourNumber, perMinuteNumber } from "@/shared/format";
import { ADA, explorerAddress, presence } from "@/shared/units";

export const dynamic = "force-dynamic";

type Query = Record<string, string | string[] | undefined>;

/** The filters the marketplace had while it lived at this address. */
const FILTERS = ["gpu", "location", "game", "maxPrice", "online"];

/** How many online machines the landing page shows. */
const LIVE = 3;

/** The example session of the receipts panel: what was locked, the price, the minutes played. */
const EXAMPLE = { lockedLovelace: 3 * ADA, pricePerMinute: ADA / 5, minutes: 3 };
/** The fee the example is worked with where the protocol is not deployed. */
const EXAMPLE_FEE_BPS = 500;

const ICONS = {
  lock: (
    <>
      <rect x="5" y="11" width="14" height="10" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </>
  ),
  play: (
    <>
      <rect x="3" y="4" width="18" height="14" />
      <path d="M10 8l5 3-5 3z" />
    </>
  ),
  back: (
    <>
      <path d="M3 12a9 9 0 1 0 3-6.7" />
      <path d="M3 4v5h5" />
    </>
  ),
};

const HOW: [icon: keyof typeof ICONS, title: string, text: string][] = [
  ["lock", "Lock ADA", "Pick a machine and lock a few ADA in a Cardano escrow. It goes to the contract, not to the seller."],
  ["play", "Play in your browser", "A real gaming PC streams to your browser, on your own Steam account. Nothing to install."],
  ["back", "End anytime", "You pay only the minutes played. Everything else comes back to your wallet in the same transaction."],
];

const SAFE = [
  ["Steam only", "Buyers see Steam, never your desktop."],
  ["Signed out after", "Every buyer leaves Steam when the session ends."],
  ["Nothing stays", "Games a buyer downloads are removed."],
  ["QR sign-in", "Buyers never type passwords on your PC."],
];

const FAQ = [
  [
    "Do I need to install anything?",
    "No. The PC streams to your browser. You need a Cardano wallet extension (Lace, Eternl) and a browser.",
  ],
  [
    "Which games can I play?",
    "The ones installed on that PC that your Steam account owns. Each listing shows its games.",
  ],
  [
    "What if the stream fails?",
    "Nothing is billed until your stream starts. End the session and the rest comes back; if nobody settles it, you take it all back after the safe-until time.",
  ],
  [
    "Is my Steam account safe?",
    "You sign in with the QR code in the Steam app, so your password is never typed on the PC, and you're signed out when the session ends.",
  ],
];

export default async function Home({ searchParams }: { searchParams: Promise<Query> }) {
  // Links to a filtered marketplace made while it was this page still work.
  const query = await searchParams;
  const old = new URLSearchParams();
  for (const name of FILTERS) {
    const value = query[name];
    const first = Array.isArray(value) ? value[0] : value;
    if (first) old.set(name, first);
  }
  if (old.size > 0) redirect(`/marketplace?${old}`);

  const { db, config } = store();
  const { network, deployment } = config;
  const online = listListings(db, {}, Date.now()).filter((listing) => presence(listing) === "Online");
  const cheapest = cheapestPerMinute(online);
  // The hero's example session is on the machine the "lowest price" is of.
  const cheapestOnline = online.find((listing) => listing.pricePerMinute === cheapest);
  const example = cheapestOnline
    ? { gpu: cheapestOnline.gpu, city: cheapestOnline.city, pricePerMinute: cheapestOnline.pricePerMinute }
    : null;
  const shown = online.slice(0, LIVE);

  // The seller's part of a minute, in percent; unknown where nothing is deployed.
  const share = deployment && 100 - deployment.feeBps / 100;
  const paid = settlement(EXAMPLE, deployment?.feeBps ?? EXAMPLE_FEE_BPS);
  const minutes = Array.from({ length: EXAMPLE.minutes }, (_, index) => index + 1);

  return (
    <div className="landing">
      <OldAnchors />
      <LiveRefresh />
      <section className="hero">
        <div className="hero-text">
          <p className="eyebrow">Pay per minute · on Cardano</p>
          <h1>
            Rent a gaming PC.
            <br />
            Play in your browser.
          </h1>
          <p className="lede">
            Lock ADA, play, end anytime. You pay only for the minutes you use; the rest comes
            straight back to your wallet.
          </p>
          <div className="actions hero-actions">
            <span className="glow">
              <Link className="btn primary big" href="/marketplace">
                Find a machine
              </Link>
            </span>
            <a className="btn big" href="#sellers">
              Earn with your GPU
            </a>
          </div>
          <p className="hero-facts">
            {online.length > 0 ? (
              <>
                <span className="dot" aria-hidden="true" />
                <span>
                  <b>{online.length}</b> online now
                </span>
                {cheapest !== undefined && (
                  <span>
                    from <b>{perHourNumber(cheapest)}</b> ADA/h
                  </span>
                )}
              </>
            ) : (
              <span>No machines online right now</span>
            )}
            <span className="extra">Nothing to install</span>
          </p>
        </div>
        <Hero3D example={example} />
        <a className="hero-next" href="#how-it-works">
          How it works <span aria-hidden="true">↓</span>
        </a>
      </section>
      <div className="hero-line chroma" />

      <section id="how-it-works" className="band alt" aria-labelledby="how">
        <div className="band-title">
          <p className="eyebrow">How it works</p>
          <h2 id="how">Three steps. No account.</h2>
        </div>
        <ol className="how">
          {HOW.map(([icon, title, text]) => (
            <li key={title}>
              <div className="how-head">
                <span className="how-icon">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                    {ICONS[icon]}
                  </svg>
                </span>
                <h3>{title}</h3>
              </div>
              <p>{text}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="band" aria-labelledby="live">
        <div className="band-head">
          <div>
            <p className="eyebrow">Marketplace</p>
            <div className="live-title">
              <h2 id="live">Live now</h2>
              <span className={online.length > 0 ? "live-count on" : "live-count"}>
                <span className="dot" aria-hidden="true" />
                {online.length} online
              </span>
            </div>
          </div>
          <Link className="more-link" href="/marketplace">
            See all machines →
          </Link>
        </div>
        <ul className="live-grid">
          {shown.map((listing) => (
            <LiveMachine key={listing.id} listing={listing} />
          ))}
          {shown.length < LIVE && (
            <li className="cta live-seller">
              <h3>Your PC here</h3>
              <p>Gaming PC idle tonight? List it and earn per minute.</p>
              <a href="#sellers">Become a seller →</a>
            </li>
          )}
        </ul>
      </section>

      <section id="billing" className="band alt duo" aria-labelledby="billing-title">
        <div>
          <p className="eyebrow violet">Your money stays on-chain</p>
          <h2 id="billing-title">Every minute is a signed receipt.</h2>
          <p className="lede">
            While you play, your browser signs one receipt per minute. The seller can claim only
            the minutes you signed, in a single transaction at the end.
          </p>
          <ul className="ticks">
            <li>If a session never settles, everything you locked is yours again after the safe-until time.</li>
            <li>No account, no card. One wallet approval to start.</li>
            <li>Escrow in Aiken, protocol settings from contracts-library.</li>
          </ul>
          {deployment && (
            <a
              className="chain-link mono"
              href={explorerAddress(network, deployment.escrow.address)}
              target="_blank"
              rel="noreferrer"
            >
              View the escrow contract on Cardanoscan ↗
            </a>
          )}
        </div>
        <div className="ledger" role="img" aria-label="An example session: three signed minutes, settled in one transaction">
          <div className="ledger-top mono">
            <span>Example session</span>
            <span>{perHourNumber(EXAMPLE.pricePerMinute)} ADA/h · {perMinuteNumber(EXAMPLE.pricePerMinute)} ADA/min</span>
          </div>
          <div className="entry">
            <b>Lock</b>
            <span>{formatAda(EXAMPLE.lockedLovelace)} into escrow</span>
            <i>tx</i>
          </div>
          {minutes.map((minute) => (
            <div className="entry minute" key={minute}>
              <b>Min {minute}</b>
              <span>{formatAda(minute * EXAMPLE.pricePerMinute)}</span>
              <i className="good">✓ signed</i>
            </div>
          ))}
          <div className="ledger-rule chroma" />
          <div className="entry claim">
            <b>Claim</b>
            <span>
              Seller {adaNumber(paid.seller)} · fee {adaNumber(paid.fee)} · <strong>{adaNumber(paid.back)} back to you</strong>
            </span>
            <i>1 tx</i>
          </div>
        </div>
      </section>

      <section id="sellers" className="band" aria-labelledby="sellers-title">
        <div className="band-title">
          <p className="eyebrow pink">Your GPU, earning</p>
          <h2 id="sellers-title">Gaming PC idle tonight? Let it pay you by the minute.</h2>
        </div>
        <ol className="steps">
          <li>
            <span className="n">01</span>
            <h3>Run SellerSetup.exe</h3>
            <p>It installs the agent and the streaming host, and detects your GPU, CPU, memory and Steam games.</p>
          </li>
          <li>
            <span className="n">02</span>
            <h3>Approve in your wallet</h3>
            <p>Open the link it shows, set your price and hours, and sign once. Your machine goes online.</p>
          </li>
          <li>
            <span className="n">03</span>
            <h3>Earn per minute</h3>
            <p>
              {share !== undefined
                ? `${share}% of every minute played goes to your wallet, claimed on-chain when each session ends.`
                : "Every minute played is paid to your wallet, claimed on-chain when each session ends."}
            </p>
          </li>
        </ol>
        <dl className="safe">
          {SAFE.map(([title, text]) => (
            <div key={title}>
              <dt>{title}</dt>
              <dd>{text}</dd>
            </div>
          ))}
        </dl>
        <div>
          <Link className="btn pink big" href="/sell">
            Become a seller
          </Link>
        </div>
      </section>

      <section className="band alt" aria-labelledby="compare-title">
        <div className="band-title">
          <p className="eyebrow">Why per minute</p>
          <h2 id="compare-title">Pay for play, not for a month.</h2>
        </div>
        <table className="cmp">
          <thead>
            <tr>
              <td />
              <th scope="col">Monthly cloud gaming</th>
              <th scope="col" className="us">
                PlayMeter
              </th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">You pay</th>
              <td>A fixed monthly plan</td>
              <td className="us">Only the minutes you play</td>
            </tr>
            <tr>
              <th scope="row">Whose machine</th>
              <td>A data center</td>
              <td className="us">A real gaming PC near you</td>
            </tr>
            <tr>
              <th scope="row">Where the money goes</th>
              <td>The platform</td>
              <td className="us">
                {share !== undefined ? `${share}% to the PC's owner` : "To the PC's owner"}, through an escrow
              </td>
            </tr>
            <tr>
              <th scope="row">Sign-up</th>
              <td>Account and card</td>
              <td className="us">A Cardano wallet</td>
            </tr>
            <tr>
              <th scope="row">If it fails</th>
              <td>Support ticket</td>
              <td className="us">Your ADA comes back after the safe-until time</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section className="band faq" aria-labelledby="faq-title">
        <div>
          <p className="eyebrow">FAQ</p>
          <h2 id="faq-title">Questions</h2>
        </div>
        <div className="faq-list">
          {FAQ.map(([question, answer], index) => (
            <details key={question} open={index === 0}>
              <summary>{question}</summary>
              <p>{answer}</p>
            </details>
          ))}
          {network !== "mainnet" && (
            <details>
              <summary>Is this real money?</summary>
              <p>
                Not yet: PlayMeter runs on Cardano&apos;s {network} testnet, where test ADA has no value.
              </p>
            </details>
          )}
        </div>
      </section>
    </div>
  );
}
