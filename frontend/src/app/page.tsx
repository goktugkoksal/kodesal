import Link from "next/link";

import { FilterBar } from "@/components/FilterBar";
import { Price } from "@/components/Price";
import { filterOptions, listListings } from "@/server/listings";
import { store } from "@/server/store";
import { filtersFrom } from "@/shared/filters";
import { duration, presence, timeOfDay } from "@/shared/units";

export const dynamic = "force-dynamic";

type Query = Record<string, string | string[] | undefined>;

export default async function Marketplace({ searchParams }: { searchParams: Promise<Query> }) {
  const query = await searchParams;
  const one = (name: string) => {
    const value = query[name];
    return (Array.isArray(value) ? value[0] : value) || undefined;
  };
  const chosen = { gpu: one("gpu"), location: one("location"), game: one("game"), maxPrice: one("maxPrice") };
  const params = new URLSearchParams(Object.entries(chosen).filter((entry): entry is [string, string] => !!entry[1]));

  const { db, config } = store();
  const options = filterOptions(db);
  const listings = listListings(db, filtersFrom(params));
  const filtered = params.size > 0;

  return (
    <>
      <section className="intro">
        <h1>Rent a gaming PC by the minute.</h1>
        <ol className="steps">
          <li>
            <p>
              <strong>Lock</strong> ADA for the longest you might play. It sits in an escrow, not
              with the seller.
            </p>
          </li>
          <li>
            <p>
              <strong>Play.</strong> Your browser signs a receipt for every minute you use.
            </p>
          </li>
          <li>
            <p>
              <strong>End</strong> whenever you like. The seller is paid for the minutes on your
              last receipt and the rest returns to your wallet.
            </p>
          </li>
        </ol>
      </section>

      {config.deployment === undefined && (
        <p className="notice">
          The escrow is not deployed on {config.network}, so there is nothing to rent here yet.
        </p>
      )}
      {config.deployment !== undefined && config.upstream === undefined && (
        <p className="notice">
          No chain provider key is set, so renting is switched off. Put BLOCKFROST_PROJECT_ID or
          DEMETER_API_KEY in frontend/.env.local and restart.
        </p>
      )}

      <section aria-labelledby="stations">
        <h2 id="stations">Stations</h2>
        <FilterBar options={options} chosen={chosen} />
        {listings.length === 0 ? (
          <p className="empty">
            {filtered ? (
              <>
                No station matches these filters. <Link href="/">Show all stations</Link>
              </>
            ) : (
              "No stations are listed yet."
            )}
          </p>
        ) : (
          <ul className="stations">
            {listings.map((listing) => (
              <li key={listing.id} className="station">
                <Price perMinute={listing.pricePerMinute} />
                <div className="station-body">
                  <h3>
                    <Link href={`/listings/${listing.id}`}>{listing.title}</Link>
                  </h3>
                  <p className={listing.online ? "presence online" : "presence"}>
                    {presence(listing)}, {listing.city}, {listing.country}
                    {listing.openFrom !== listing.openTo && (
                      <>
                        , open {timeOfDay(listing.openFrom)} to {timeOfDay(listing.openTo)} UTC
                      </>
                    )}
                  </p>
                  {listing.lowBalance && (
                    <p className="fine warning">
                      The agent&apos;s balance is low; it may not be able to close a session.
                    </p>
                  )}
                  <dl className="specs">
                    <dt>GPU</dt>
                    <dd>
                      {listing.gpu}
            {listing.vramGb > 0 && <>, {listing.vramGb} GB</>}
                    </dd>
                    <dt>Memory</dt>
                    <dd>{listing.ramGb} GB</dd>
                    <dt>Longest rental</dt>
                    <dd>{duration(listing.maxMinutes)}</dd>
                  </dl>
                  <ul className="games" aria-label="Games installed">
                    {listing.games.map((game) => (
                      <li key={game}>{game}</li>
                    ))}
                  </ul>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
