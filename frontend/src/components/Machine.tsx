import Link from "next/link";

import { Price } from "@/components/Price";
import { RentAction } from "@/components/RentAction";
import { PresenceBadge, stateClass } from "@/components/ui";
import type { Listing } from "@/server/listings";
import type { SellerSummary } from "@/server/reputation";
import { cpuLabel, cpuShort, gpuShort } from "@/shared/hardware";
import { ago } from "@/shared/money";
import { sellerLine } from "@/shared/reputation";
import { perHourNumber } from "@/shared/format";
import { duration, presence, timeOfDay } from "@/shared/units";

/**
 * A machine on the marketplace: what it is, what it costs, who rents it out,
 * whether it can be rented now. `preview` draws it as a buyer sees it
 * whoever is looking, with nothing on it to follow: for the seller's own
 * page, where the card shows what a change would look like.
 */
export function Machine({
  listing,
  now,
  seller,
  preview,
}: {
  listing: Listing;
  now: number;
  seller?: SellerSummary;
  preview?: boolean;
}) {
  const state = presence(listing);
  const rentable = state === "Online";
  const kind = stateClass(listing);
  return (
    <li className={rentable ? "machine" : "machine away"}>
      <div className={rentable ? "stripe chroma" : `stripe ${kind}`} />
      <div className="machine-in">
        <div className="machine-head">
          <div>
            <h3>{preview ? listing.title : <Link href={`/listings/${listing.id}`}>{listing.title}</Link>}</h3>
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
        {state === "Paused" && <p className="why">The seller has paused rentals for now. Check back later.</p>}
        {state === "Starting up" && <p className="why">The machine is getting Steam ready. It can be rented in a few minutes.</p>}

        <dl className="stats specs">
          <div>
            <dt>GPU</dt>
            <dd title={listing.gpu}>
              {gpuShort(listing.gpu)}
              {listing.vramGb > 0 && <> · {listing.vramGb} GB</>}
            </dd>
          </div>
          <div>
            <dt>CPU · RAM</dt>
            <dd title={cpuLabel(listing.cpu)}>
              {cpuShort(listing.cpu)} · {listing.ramGb} GB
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

        {seller &&
          (preview ? (
            <p className="seller-line">{sellerLine(seller)}</p>
          ) : (
            <p className="seller-line">
              <Link href={`/sellers/${seller.id}`}>{sellerLine(seller)}</Link>
            </p>
          ))}

        <div className="machine-foot">
          <Price perMinute={listing.pricePerMinute} />
          {preview ? (
            <span className={rentable ? "glow" : undefined}>
              <button type="button" className={rentable ? "btn primary" : "btn"} disabled={!rentable} tabIndex={-1}>
                {rentable ? "Rent & play" : state === "Offline" ? "Unavailable" : state}
              </button>
            </span>
          ) : (
            <RentAction listing={{ id: listing.id, sellerKey: listing.sellerKey }} state={state} glow />
          )}
        </div>
      </div>
    </li>
  );
}

/** The marketplace's invitation to sellers, drawn in the place of a machine. */
export function SellerCard() {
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

/** A machine that is online, in short: for the landing page's "Live now". */
export function LiveMachine({ listing }: { listing: Listing }) {
  return (
    <li className="machine live-card">
      <div className="stripe chroma" />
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
        {listing.games.length > 0 && (
          <ul className="chips" aria-label="Games on this machine">
            {listing.games.slice(0, 3).map((game) => (
              <li key={game}>{game}</li>
            ))}
            {listing.games.length > 3 && <li>+{listing.games.length - 3} more</li>}
          </ul>
        )}
        <div className="machine-foot">
          <p className="price-short">
            {perHourNumber(listing.pricePerMinute)} <small>ADA/h</small>
          </p>
          <RentAction listing={{ id: listing.id, sellerKey: listing.sellerKey }} state="Online" />
        </div>
      </div>
    </li>
  );
}
