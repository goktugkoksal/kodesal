import Link from "next/link";

import { FilterBar } from "@/components/FilterBar";
import { Hero3D } from "@/components/hero3d/Hero3D";
import { Price } from "@/components/Price";
import { PresenceBadge, StateCard, stateClass } from "@/components/ui";
import { filterOptions, listListings, type Listing } from "@/server/listings";
import { store } from "@/server/store";
import { filtersFrom, onlineOnly } from "@/shared/filters";
import { cpuLabel } from "@/shared/hardware";
import { ago, cheapestPerMinute } from "@/shared/money";
import { ada, duration, presence, timeOfDay } from "@/shared/units";

export const dynamic = "force-dynamic";

type Query = Record<string, string | string[] | undefined>;

const HOW = [
  ["Pick a machine", "Games, region and price up front."],
  ["Lock ADA once", "One wallet approval. No sign-up."],
  ["Play in the browser", "Nothing to install. Billed by the minute."],
  ["End anytime", "Unused ADA returns automatically."],
];

function Machine({ listing, now }: { listing: Listing; now: number }) {
  const state = presence(listing);
  const rentable = state === "Online";
  const kind = stateClass(listing);
  return (
    <li className={rentable ? "machine" : "machine away"}>
      <div className={rentable ? "stripe chroma" : `stripe ${kind}`} />
      <div className="machine-in">
        <div className="machine-head">
          <div>
            <h3>
              <Link href={`/listings/${listing.id}`}>{listing.title}</Link>
            </h3>
            <p className="place">
              {listing.city}, {listing.country}
            </p>
          </div>
          <PresenceBadge listing={listing} />
        </div>

        {state === "Offline" && (
          <p className="why">Last seen {ago(listing.lastSeenAt, now)}. You can&apos;t rent it until it&apos;s back.</p>
        )}
        {state === "In use" && (
          <p className="why">Someone is playing. One player per machine; it frees up when their session ends.</p>
        )}
        {state === "Closed now" && (
          <p className="why">
            Open every day from {timeOfDay(listing.openFrom)} to {timeOfDay(listing.openTo)} UTC.
          </p>
        )}

        <dl className="stats three">
          <div>
            <dt>GPU</dt>
            <dd>
              {listing.gpu}
              {listing.vramGb > 0 && <>, {listing.vramGb} GB</>}
            </dd>
          </div>
          <div>
            <dt>CPU · RAM</dt>
            <dd>
              {cpuLabel(listing.cpu)} · {listing.ramGb} GB
            </dd>
          </div>
          <div>
            <dt>Play up to</dt>
            <dd>{duration(listing.maxMinutes)}</dd>
          </div>
        </dl>

        {listing.games.length > 0 && (
          <ul className="chips" aria-label="Games on this machine">
            {listing.games.slice(0, 6).map((game) => (
              <li key={game}>{game}</li>
            ))}
            {listing.games.length > 6 && <li>+{listing.games.length - 6} more</li>}
          </ul>
        )}

        {listing.lowBalance && (
          <p className="mark">Low balance: this machine may be slow to settle a session.</p>
        )}

        <div className="machine-foot">
          <Price perMinute={listing.pricePerMinute} />
          {rentable ? (
            <span className="glow">
              <Link className="btn primary" href={`/listings/${listing.id}`}>
                Rent &amp; play
              </Link>
            </span>
          ) : (
            <button type="button" className="btn" disabled>
              {state === "Offline" ? "Unavailable" : state}
            </button>
          )}
        </div>
      </div>
    </li>
  );
}

function SellerCard() {
  return (
    <>
      <p className="eyebrow pink">Your GPU, earning</p>
      <h2>
        Gaming PC idle tonight?
        <br />
        List it in one command.
      </h2>
      <p>
        The agent detects your hardware and games. You set the price; buyers pay you per minute,
        on-chain.
      </p>
      <Link className="btn pink" href="/sell">
        Become a seller
      </Link>
    </>
  );
}

export default async function Marketplace({ searchParams }: { searchParams: Promise<Query> }) {
  const query = await searchParams;
  const one = (name: string) => {
    const value = query[name];
    return (Array.isArray(value) ? value[0] : value) || undefined;
  };
  const chosen = {
    gpu: one("gpu"),
    location: one("location"),
    game: one("game"),
    maxPrice: one("maxPrice"),
    online: one("online"),
  };
  const params = new URLSearchParams(Object.entries(chosen).filter((entry): entry is [string, string] => !!entry[1]));

  const { db, config } = store();
  const now = Date.now();
  const options = filterOptions(db);
  const online = listListings(db, {}, now).filter((listing) => presence(listing) === "Online");
  const cheapest = cheapestPerMinute(online);
  // The hero's example session is on the machine the "lowest price" is of.
  const cheapestOnline = online.find((listing) => listing.pricePerMinute === cheapest);
  const example = cheapestOnline
    ? { gpu: cheapestOnline.gpu, city: cheapestOnline.city, pricePerMinute: cheapestOnline.pricePerMinute }
    : null;
  const matching = listListings(db, filtersFrom(params), now);
  const listings = onlineOnly(params) ? matching.filter((listing) => presence(listing) === "Online") : matching;
  const filtered = params.size > 0;

  return (
    <>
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
              <a className="btn primary big" href="#listings">
                Find a machine
              </a>
            </span>
            <Link className="btn big" href="/sell">
              Earn with your GPU
            </Link>
          </div>
          <div className="hero-facts">
            <dl className="hero-stats">
              <div className="online">
                <dt>{online.length === 1 ? "Machine online" : "Machines online"}</dt>
                <dd>{online.length}</dd>
              </div>
              {cheapest !== undefined && (
                <div>
                  <dt>Lowest price</dt>
                  <dd>
                    <small>from</small> {ada(cheapest)} <small>ADA/min</small>
                  </dd>
                </div>
              )}
            </dl>
            <span className="tag quiet">Nothing to install</span>
          </div>
        </div>
        <Hero3D example={example} />
      </section>

      {config.deployment === undefined && (
        <div className="section">
          <StateCard label="Renting is off" title={`Not set up on ${config.network} yet`} tone="slow">
            <p>The contract is not deployed on this network, so there is nothing to rent here yet.</p>
          </StateCard>
        </div>
      )}
      {config.deployment !== undefined && config.upstream === undefined && (
        <div className="section">
          <StateCard label="Renting is off" title="This site is not connected to Cardano" tone="slow">
            <p>
              Whoever runs it needs to put BLOCKFROST_PROJECT_ID or DEMETER_API_KEY in
              frontend/.env.local and restart.
            </p>
          </StateCard>
        </div>
      )}

      <section id="listings" aria-labelledby="machines">
        <h2 id="machines" className="visually-hidden">
          Machines
        </h2>
        <FilterBar options={options} chosen={chosen} />
        {listings.length === 0 ? (
          <div className="section">
            {filtered ? (
              <StateCard label="No match" title="No machine matches these filters" tone="empty">
                <p>Loosen a filter, or see everything that is listed.</p>
                <div className="actions">
                  <Link className="btn" href="/">
                    Show all machines
                  </Link>
                </div>
              </StateCard>
            ) : (
              <StateCard label="Empty marketplace" title="No machines online right now" tone="empty">
                <p>
                  Sellers come online when their PCs are free, often in the evening. Check back
                  soon, or list your own.
                </p>
                <div className="actions">
                  <Link className="btn pink" href="/sell">
                    Become a seller
                  </Link>
                </div>
              </StateCard>
            )}
          </div>
        ) : (
          <ul className="machines">
            {listings.map((listing) => (
              <Machine key={listing.id} listing={listing} now={now} />
            ))}
            <li className="cta">
              <SellerCard />
            </li>
          </ul>
        )}
      </section>

      <section aria-labelledby="how">
        <h2 id="how" className="visually-hidden">
          How it works
        </h2>
        <ol className="how">
          {HOW.map(([title, text], index) => (
            <li key={title}>
              <span className="n">0{index + 1}</span>
              <h3>{title}</h3>
              <p>{text}</p>
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}
