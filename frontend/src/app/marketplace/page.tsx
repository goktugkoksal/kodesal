import Link from "next/link";

import { LiveRefresh } from "@/components/LiveRefresh";
import { FilterBar } from "@/components/FilterBar";
import { Machine, SellerCard } from "@/components/Machine";
import { StateCard } from "@/components/ui";
import { filterOptions, listListings } from "@/server/listings";
import { sellerSummaries } from "@/server/reputation";
import { store } from "@/server/store";
import { filtersFrom, onlineOnly } from "@/shared/filters";
import { cheapestPerMinute } from "@/shared/money";
import { perHourNumber } from "@/shared/format";
import { presence } from "@/shared/units";

export const dynamic = "force-dynamic";
export const metadata = { title: "Marketplace" };

type Query = Record<string, string | string[] | undefined>;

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
  const matching = listListings(db, filtersFrom(params), now);
  const listings = onlineOnly(params) ? matching.filter((listing) => presence(listing) === "Online") : matching;
  const sellers = sellerSummaries(db, listings);
  const filtered = params.size > 0;

  return (
    <>
      <LiveRefresh />
      <section className="market-head">
        <div>
          <h1>Machines online now</h1>
          <p className="lede">
            Pick one, lock ADA once and play in your browser. You pay only for the minutes you use.
          </p>
        </div>
        <dl className="market-stats">
          <div className={online.length > 0 ? "online" : undefined}>
            <dt>Online</dt>
            <dd>{online.length}</dd>
          </div>
          {/* Its place is kept while no machine is online, so the counts do not move when one comes on. */}
          <div className={cheapest === undefined ? "reserved" : undefined} aria-hidden={cheapest === undefined || undefined}>
            <dt>From ADA/h</dt>
            <dd>{cheapest === undefined ? "0" : perHourNumber(cheapest)}</dd>
          </div>
        </dl>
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

      <section aria-labelledby="machines">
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
                  <Link className="btn" href="/marketplace">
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
              <Machine
                key={listing.id}
                listing={listing}
                now={now}
                seller={listing.sellerKey === null ? undefined : sellers.get(listing.sellerKey)}
              />
            ))}
            <li className="cta">
              <SellerCard />
            </li>
          </ul>
        )}
      </section>
    </>
  );
}
