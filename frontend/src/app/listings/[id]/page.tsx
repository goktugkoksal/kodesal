import Link from "next/link";
import { notFound } from "next/navigation";

import { LiveRefresh } from "@/components/LiveRefresh";
import { Price } from "@/components/Price";
import { RentPanel } from "@/components/RentPanel";
import { OnChain, PresenceBadge, StateCard } from "@/components/ui";
import { getListing } from "@/server/listings";
import { sellerSummaries } from "@/server/reputation";
import { store } from "@/server/store";
import { exactAda, exactLovelace } from "@/shared/format";
import { cpuLabel } from "@/shared/hardware";
import { ratingLine, sellerLine } from "@/shared/reputation";
import { duration, shorten, timeOfDay } from "@/shared/units";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props) {
  const { id } = await params;
  const listing = getListing(store().db, decodeURIComponent(id));
  return { title: listing?.title ?? "Machine" };
}

export default async function ListingPage({ params }: Props) {
  const { id } = await params;
  const { db, config } = store();
  const listing = getListing(db, decodeURIComponent(id));
  if (listing === undefined || listing.seller === null) notFound();
  const { seller } = listing;
  const { deployment, upstream, network } = config;
  const who = listing.sellerKey === null ? undefined : sellerSummaries(db, [listing]).get(listing.sellerKey);

  return (
    <div className="split">
      <LiveRefresh />
      <article>
        <Link className="back" href="/marketplace">
          ← All machines
        </Link>
        <div className="title-row">
          <h1>{listing.title}</h1>
          <PresenceBadge listing={listing} />
        </div>
        <p className="lede">
          {listing.city}, {listing.country} · plays in your browser, nothing to install
          {listing.openFrom !== listing.openTo && (
            <>
              {" "}
              · open {timeOfDay(listing.openFrom)} to {timeOfDay(listing.openTo)} UTC
            </>
          )}
        </p>
        {listing.description && <p className="lede">{listing.description}</p>}
        {who && (
          <p className="seller-line" style={{ marginTop: 14 }}>
            <Link href={`/sellers/${who.id}`} title={ratingLine(who)}>
              {sellerLine(who)} · seller&apos;s record →
            </Link>
          </p>
        )}
        {listing.lowBalance && (
          <p className="mark" style={{ marginTop: 16 }}>
            Low balance: this machine may be slow to settle a session.
          </p>
        )}

        <section className="section" aria-labelledby="hardware">
          <h2 id="hardware" className="label">
            Hardware · detected by the machine
          </h2>
          <dl className="stats two">
            <div>
              <dt>GPU</dt>
              <dd>
                {listing.gpu}
                {listing.vramGb > 0 && <>, {listing.vramGb} GB</>}
              </dd>
            </div>
            <div>
              <dt>CPU</dt>
              <dd>{cpuLabel(listing.cpu)}</dd>
            </div>
            <div>
              <dt>Memory</dt>
              <dd>{listing.ramGb} GB</dd>
            </div>
            <div>
              <dt>System</dt>
              <dd>{listing.os}</dd>
            </div>
          </dl>
        </section>

        <section className="section" aria-labelledby="games">
          <h2 id="games" className="label">
            Games on this machine
          </h2>
          {listing.games.length === 0 ? (
            <p className="muted">
              {listing.steamOnly ? "None installed yet." : "None listed. Sign in to Steam and install your own."}
            </p>
          ) : (
            <ul className="chips">
              {listing.games.map((game) => (
                <li key={game}>{game}</li>
              ))}
            </ul>
          )}
          <p className="note" style={{ marginTop: 14, maxWidth: "62ch" }}>
            You sign in to Steam with your own account. Use the Steam app&apos;s QR code so your
            password never touches this PC.
          </p>
          {listing.steamOnly && (
            <p className="note" style={{ marginTop: 8, maxWidth: "62ch" }}>
              Only games installed on this PC can be played. New downloads are removed when your session
              ends.
            </p>
          )}
        </section>

        <div className="section">
          <OnChain title="How payment works">
            <ol>
              <li>Your ADA is locked in a Cardano smart contract. It is not sent to the seller.</li>
              <li>Each minute you play, this page signs a receipt. Only signed minutes can be paid.</li>
              <li>
                When you stop, the seller gets the minutes you played and the rest returns to you in
                the same transaction.
              </li>
              <li>
                If the seller never collects, you can take everything back after the safe-until
                time shown in your session.
              </li>
            </ol>
          </OnChain>
          <OnChain>
            <dl className="rows">
              <div>
                <dt>Seller is paid at</dt>
                <dd title={seller}>{shorten(seller, 16, 8)}</dd>
              </div>
              <div>
                <dt>Claim key</dt>
                <dd title={listing.claimKey}>{shorten(listing.claimKey, 16, 8)}</dd>
              </div>
              {deployment && (
                <div>
                  <dt>Escrow contract</dt>
                  <dd title={deployment.escrow.address}>{shorten(deployment.escrow.address, 16, 8)}</dd>
                </div>
              )}
              <div>
                <dt>
                  Price per minute <small>exact</small>
                </dt>
                <dd className="mono" title={exactLovelace(listing.pricePerMinute)}>
                  {exactAda(listing.pricePerMinute)} ADA
                </dd>
              </div>
              <div>
                <dt>Longest rental</dt>
                <dd>{duration(listing.maxMinutes)}</dd>
              </div>
            </dl>
          </OnChain>
        </div>
      </article>

      <aside>
        {deployment === undefined || upstream === undefined ? (
          <StateCard label="Renting is off" title="This machine can't be rented here yet" tone="slow">
            <p>
              {deployment === undefined
                ? `The contract is not deployed on ${network}.`
                : "This site is not connected to Cardano: no chain provider key is set in frontend/.env.local."}
            </p>
          </StateCard>
        ) : (
          <div className="frame chroma">
            <div className="frame-in rent">
              <Price perMinute={listing.pricePerMinute} large />
              <RentPanel
                listing={{ ...listing, seller }}
                network={network}
                settingsPolicyId={deployment.settings.policyId}
              />
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}
