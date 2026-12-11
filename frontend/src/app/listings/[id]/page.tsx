import Link from "next/link";
import { notFound } from "next/navigation";

import { Price } from "@/components/Price";
import { RentPanel } from "@/components/RentPanel";
import { getListing } from "@/server/listings";
import { store } from "@/server/store";
import { duration, presence, shorten, timeOfDay } from "@/shared/units";

export const dynamic = "force-dynamic";

export default async function ListingPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { db, config } = store();
  const listing = getListing(db, decodeURIComponent(id));
  if (listing === undefined || listing.seller === null) notFound();
  const { seller } = listing;
  const { deployment, upstream, network } = config;

  return (
    <div className="detail">
      <article>
        <p className="back">
          <Link href="/">All stations</Link>
        </p>
        <h1>{listing.title}</h1>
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
        {listing.description && <p className="lede">{listing.description}</p>}

        <h2>Hardware</h2>
        <dl className="specs wide">
          <dt>GPU</dt>
          <dd>
            {listing.gpu}
            {listing.vramGb > 0 && <>, {listing.vramGb} GB</>}
          </dd>
          <dt>CPU</dt>
          <dd>{listing.cpu}</dd>
          <dt>Memory</dt>
          <dd>{listing.ramGb} GB</dd>
          <dt>System</dt>
          <dd>{listing.os}</dd>
          <dt>Longest rental</dt>
          <dd>{duration(listing.maxMinutes)}</dd>
        </dl>

        <h2>Games installed</h2>
        {listing.games.length === 0 ? (
          <p>None listed.</p>
        ) : (
          <ul className="games">
            {listing.games.map((game) => (
              <li key={game}>{game}</li>
            ))}
          </ul>
        )}

        <h2>Who gets paid</h2>
        <dl className="specs wide">
          <dt>Seller</dt>
          <dd className="mono" title={seller}>
            {shorten(seller, 16, 8)}
          </dd>
          <dt>Claim key</dt>
          <dd className="mono" title={listing.claimKey}>
            {shorten(listing.claimKey, 16, 8)}
          </dd>
          {deployment && (
            <>
              <dt>Escrow</dt>
              <dd className="mono" title={deployment.escrow.address}>
                {shorten(deployment.escrow.address, 16, 8)}
              </dd>
            </>
          )}
        </dl>
      </article>

      <aside className="rent">
        <Price perMinute={listing.pricePerMinute} />
        {deployment === undefined || upstream === undefined ? (
          <p className="rent-body">
            Renting is switched off: {deployment === undefined
              ? `the escrow is not deployed on ${network}.`
              : "no chain provider key is set in frontend/.env.local."}
          </p>
        ) : (
          <RentPanel
            listing={{ ...listing, seller }}
            network={network}
            settingsPolicyId={deployment.settings.policyId}
          />
        )}
      </aside>
    </div>
  );
}
