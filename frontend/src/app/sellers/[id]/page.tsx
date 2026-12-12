import Link from "next/link";
import { notFound } from "next/navigation";

import { Machine } from "@/components/Machine";
import { sellerProfile } from "@/server/reputation";
import { store } from "@/server/store";
import { monthOf, ratingLine, TAG_LABELS, waitText } from "@/shared/reputation";
import { formatAda } from "@/shared/format";
import { explorerAddress, explorerTx, shorten } from "@/shared/units";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };

/** How many of a seller's transactions the page lists; the counts above cover all of them. */
const LISTED = 50;

export async function generateMetadata({ params }: Props) {
  const { id } = await params;
  return { title: `Seller ${shorten(decodeURIComponent(id), 8, 4)}` };
}

const day = (at: number) =>
  new Date(at).toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/**
 * A seller's public record. The seller is a wallet, told by its payment key
 * hash (the id in the address of this page). Everything counted here comes
 * from sessions settled on-chain and is listed below with its transactions;
 * a rental from the seller's own wallet counts nowhere.
 */
export default async function SellerPage({ params }: Props) {
  const { id } = await params;
  const { db, config } = store();
  const { network, deployment } = config;
  const now = Date.now();
  const seller = sellerProfile(db, decodeURIComponent(id), deployment?.feeBps ?? 0, now);
  if (seller === undefined) notFound();
  const tx = (hash: string) => (
    <a href={explorerTx(network, hash)} target="_blank" rel="noreferrer" className="mono">
      {shorten(hash, 8, 6)} ↗
    </a>
  );
  const settled = seller.claims.length;

  return (
    <section>
      <Link className="back" href="/marketplace">
        ← All machines
      </Link>
      <p className="eyebrow pink">Seller</p>
      <h1 className="seller-name" title={seller.address}>
        {shorten(seller.address, 14, 8)}
      </h1>
      <p className="lede">
        <span className="rating-line">{ratingLine(seller)}</span>
        {seller.since !== null && <> · seller since {monthOf(seller.since)}</>}
      </p>
      {seller.summary.tags.length > 0 && (
        <ul className="chips" aria-label="What players said">
          {seller.summary.tags.map(({ tag, count }) => (
            <li key={tag}>
              {TAG_LABELS[tag]} · {count}
            </li>
          ))}
        </ul>
      )}

      <dl className="stats four" style={{ marginTop: 28 }}>
        <div>
          <dt>Seller since</dt>
          <dd>{seller.since === null ? "Not known" : day(seller.since)}</dd>
        </div>
        <div>
          <dt>Machines</dt>
          <dd>
            <a href="#machines">{seller.machines.length}</a>
          </dd>
        </div>
        <div>
          <dt>Sessions settled</dt>
          <dd>{settled > 0 ? <a href="#settled">{settled}</a> : 0}</dd>
        </div>
        <div>
          <dt>Minutes played</dt>
          <dd>{settled > 0 ? <a href="#settled">{seller.minutes.toLocaleString("en-US")}</a> : 0}</dd>
        </div>
        <div>
          <dt>Unique players</dt>
          <dd>{seller.players > 0 ? <a href="#settled">{seller.players}</a> : 0}</dd>
        </div>
        <div>
          <dt>Ended in a refund</dt>
          <dd>{seller.refunds.length > 0 ? <a href="#refunds">{seller.refunds.length}</a> : 0}</dd>
        </div>
        <div>
          <dt>Uptime · last 7 days</dt>
          <dd title={seller.uptime ? `Measured since ${day(seller.uptime.since)}` : undefined}>
            {seller.uptime === null ? "Not measured yet" : `${Math.round(seller.uptime.share * 100)}%`}
          </dd>
        </div>
        <div>
          <dt>Lock to stream</dt>
          <dd>{seller.lockToStreamMs === null ? "No stream yet" : `${waitText(seller.lockToStreamMs)} on average`}</dd>
        </div>
      </dl>
      <p className="note" style={{ marginTop: 12, maxWidth: "80ch" }}>
        Sessions, minutes, players and refunds are counted from escrows settled on Cardano, each listed below
        with its transactions. Ratings come only from buyers of paid, settled sessions. A rental from the
        seller&apos;s own wallet is counted nowhere. Uptime is the share of five-minute spans in which the
        seller&apos;s agents were heard from{seller.uptime && <>, measured since {day(seller.uptime.since)}</>}.{" "}
        <a href={explorerAddress(network, seller.address)} target="_blank" rel="noreferrer">
          Payout address on Cardanoscan ↗
        </a>
      </p>

      <section className="section" aria-labelledby="machines">
        <h2 id="machines" className="label">
          Machines
        </h2>
        <ul className="machines">
          {seller.machines.map((listing) => (
            <Machine key={listing.id} listing={listing} now={now} />
          ))}
        </ul>
      </section>

      <section className="section" aria-labelledby="settled">
        <h2 id="settled" className="label">
          Sessions settled · {settled}
        </h2>
        {settled === 0 ? (
          <p className="muted">None yet. A session shows here once the seller&apos;s claim has spent its escrow.</p>
        ) : (
          <div className="table-wrap">
            <table className="txs">
              <thead>
                <tr>
                  <th scope="col">Settled</th>
                  <th scope="col">Minutes</th>
                  <th scope="col">Paid to seller</th>
                  <th scope="col">Lock</th>
                  <th scope="col">Claim</th>
                </tr>
              </thead>
              <tbody>
                {seller.claims.slice(0, LISTED).map((claim) => (
                  <tr key={claim.lockTxHash}>
                    <td>{day(claim.at)}</td>
                    <td className="mono">{claim.minutes}</td>
                    <td className="mono">{formatAda(claim.lovelace)}</td>
                    <td>{tx(claim.lockTxHash)}</td>
                    <td>{tx(claim.claimTx)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {settled > LISTED && <p className="note">The latest {LISTED} of {settled}.</p>}
      </section>

      <section className="section" aria-labelledby="refunds">
        <h2 id="refunds" className="label">
          Sessions ended in a refund · {seller.refunds.length}
        </h2>
        {seller.refunds.length === 0 ? (
          <p className="muted">None. Every session this seller&apos;s machines took on was settled by a claim.</p>
        ) : (
          <div className="table-wrap">
            <table className="txs">
              <thead>
                <tr>
                  <th scope="col">Refunded</th>
                  <th scope="col">Lock</th>
                  <th scope="col">Refund</th>
                </tr>
              </thead>
              <tbody>
                {seller.refunds.slice(0, LISTED).map((refund) => (
                  <tr key={refund.lockTxHash}>
                    <td>{day(refund.at)}</td>
                    <td>{tx(refund.lockTxHash)}</td>
                    <td>{tx(refund.refundTx)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="note" style={{ marginTop: 12, maxWidth: "80ch" }}>
          A session the machine took on whose whole lock went back to the buyer after the deadline: nothing was
          played, or the seller&apos;s agent did not claim in time.
        </p>
      </section>
    </section>
  );
}
