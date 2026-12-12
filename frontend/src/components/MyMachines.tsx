"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { BackendError, fetchMachines, postTerms, type OwnMachine } from "@/client/api";
import { loadLibrary, useWallet } from "@/client/wallet";
import type { Network } from "@/server/config";
import type { Listing } from "@/server/listings";
import type { SellerSummary } from "@/server/reputation";
import { cpuLabel, machineName, MAX_MACHINE_NAME } from "@/shared/hardware";
import { ago } from "@/shared/money";
import { ADA, ada, duration, explorerTx, perMinute, presence, shorten, timeOfDay } from "@/shared/units";

import { Machine } from "./Machine";
import { PresenceBadge, StateCard } from "./ui";
import { chooseWallet } from "./WalletButton";

const RENTALS = [30, 60, 120, 180, 240, 480];
const REFRESH_MS = 15_000;
const MIN_PER_MINUTE = 10_000;

const day = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

type Answer = { machines: OwnMachine[]; seller: SellerSummary | null; now: number; of: string };

/**
 * The machines the connected wallet is the seller of: each as buyers see it,
 * with what the seller may change (name, price, longest rental, paused or
 * available), what only the machine's agent or a new onboarding changes, and
 * what it has earned. Every change is signed with the seller's wallet; the
 * backend takes it from nobody else.
 */
export function MyMachines({ network }: { network: Network }) {
  const { address, installed } = useWallet();
  const [answer, setAnswer] = useState<Answer>();
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    if (address === undefined) return;
    fetchMachines(address).then(
      (found) => {
        setFailed(false);
        setAnswer({ ...found, of: address });
      },
      () => setFailed(true),
    );
  }, [address]);

  useEffect(() => {
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  const current = answer !== undefined && answer.of === address ? answer : undefined;

  return (
    <section>
      <p className="eyebrow pink">Your GPU, earning</p>
      <h1>My machines</h1>
      <p className="lede">
        What buyers see of your machines, what you can change about them, and what they have earned. Every
        change is signed with your wallet: a signature, not a payment.
      </p>
      {address === undefined ? (
        <div className="section">
          <StateCard label="No wallet" title="Connect the wallet your machines pay" tone="empty">
            <p>
              {installed?.length === 0
                ? "No Cardano wallet was found in this browser."
                : "Your machines are found by the wallet they pay, so connect that one."}
            </p>
            <div className="actions">
              <button type="button" className="btn primary" onClick={chooseWallet}>
                Connect wallet
              </button>
            </div>
          </StateCard>
        </div>
      ) : current === undefined ? (
        <div className="section">
          {failed ? (
            <StateCard label="Not loaded" title="Your machines could not be read" tone="slow">
              <div className="actions">
                <button type="button" className="btn orange" onClick={load}>
                  Try again
                </button>
              </div>
            </StateCard>
          ) : (
            <StateCard label="Machines" title="Looking for your machines" busy />
          )}
        </div>
      ) : current.machines.length === 0 ? (
        <div className="section">
          <StateCard label="Nothing yet" title="No machine pays this wallet" tone="empty">
            <p>
              A machine shows here once you have signed for it from the link its setup printed. Connected the
              wrong wallet? Switch to the one you are paid to.
            </p>
            <div className="actions">
              <Link className="btn pink" href="/sell">
                Become a seller
              </Link>
            </div>
          </StateCard>
        </div>
      ) : (
        current.machines.map((machine) => (
          <Manager
            key={machine.listing.id}
            machine={machine}
            seller={current.seller ?? undefined}
            now={current.now}
            network={network}
            onSaved={load}
          />
        ))
      )}
    </section>
  );
}

type Busy = "idle" | "signing" | "saving";

function Manager({
  machine,
  seller,
  now,
  network,
  onSaved,
}: {
  machine: OwnMachine;
  seller: SellerSummary | undefined;
  now: number;
  network: Network;
  onSaved(): void;
}) {
  const { wallet, address } = useWallet();
  // The listing as last saved here, until the next look at the marketplace brings the same.
  const [saved, setSaved] = useState<Listing>();
  const listing = saved !== undefined && saved.id === machine.listing.id ? { ...machine.listing, ...termsOf(saved) } : machine.listing;

  const [name, setName] = useState(listing.name);
  const [price, setPrice] = useState(String((listing.pricePerMinute * 60) / ADA));
  const [maxMinutes, setMaxMinutes] = useState(listing.maxMinutes);
  const [paused, setPaused] = useState(listing.paused);
  const [busy, setBusy] = useState<Busy>("idle");
  const [problem, setProblem] = useState<string>();
  const [done, setDone] = useState(false);

  const hourly = Number(price);
  const priceOk = Number.isFinite(hourly) && perMinute(hourly) >= MIN_PER_MINUTE;
  const draft: Listing = {
    ...listing,
    name: name.trim(),
    title: machineName(name, listing.gpu),
    pricePerMinute: priceOk ? perMinute(hourly) : listing.pricePerMinute,
    maxMinutes,
    paused,
  };
  const changed =
    draft.name !== listing.name ||
    draft.pricePerMinute !== listing.pricePerMinute ||
    draft.maxMinutes !== listing.maxMinutes ||
    draft.paused !== listing.paused;
  const state = presence(listing);

  async function save() {
    if (wallet === undefined || address === undefined) return chooseWallet();
    if (listing.seller === null) return;
    setProblem(undefined);
    setDone(false);
    try {
      setBusy("signing");
      const { signSellerTerms } = await loadLibrary();
      const terms = {
        claimKey: listing.claimKey,
        // The address the listing was bound to; this wallet's key signs for it.
        payout: listing.seller,
        listingId: listing.id,
        pricePerMinute: draft.pricePerMinute,
        maxMinutes: draft.maxMinutes,
        openFrom: listing.openFrom,
        openTo: listing.openTo,
        name: draft.name,
        // The time is also what keeps these terms from being sent again later.
        at: Date.now(),
        paused: draft.paused,
      };
      const signature = await signSellerTerms(wallet, address, terms);
      setBusy("saving");
      setSaved(await postTerms(listing.id, { ...terms, signature }));
      setDone(true);
      onSaved();
    } catch (cause) {
      setProblem(
        cause instanceof BackendError
          ? cause.message
          : cause instanceof Error && cause.message
            ? `Nothing was saved. ${cause.message}`
            : "Nothing was saved: the wallet did not sign.",
      );
    } finally {
      setBusy("idle");
    }
  }

  const heading = `machine-${listing.id}`;
  return (
    <article className="manage" aria-labelledby={heading}>
      <header className="manage-head">
        <div>
          <h2 id={heading}>{listing.title}</h2>
          <p className="note">
            {state === "Offline"
              ? `Offline · last seen ${ago(listing.lastSeenAt, now)}`
              : state === "Paused"
                ? "Paused · the agent is running, nobody can rent it"
                : state === "In use"
                  ? "In use · someone is playing"
                  : state === "Closed now"
                    ? `Closed now · open ${timeOfDay(listing.openFrom)} to ${timeOfDay(listing.openTo)} UTC`
                    : "Online · buyers can rent it"}
          </p>
        </div>
        <PresenceBadge listing={listing} />
      </header>

      <div className="manage-grid">
        <div>
          <p className="label">As buyers see it{changed && " · with your changes"}</p>
          <ul className="machines preview" aria-label="Preview of the marketplace card">
            <Machine listing={draft} now={now} seller={seller} preview />
          </ul>
          <p className="note" style={{ marginTop: 12 }}>
            <Link href={`/listings/${encodeURIComponent(listing.id)}`}>Open the listing →</Link>
          </p>
        </div>

        <div className="frame chroma">
          <section className="frame-in" aria-label="What you can change">
            <h3>Name, price &amp; availability</h3>
            <fieldset disabled={busy !== "idle"} className="form">
              <label className="field">
                <span>Machine name</span>
                <input
                  type="text"
                  maxLength={MAX_MACHINE_NAME}
                  placeholder={listing.gpu}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
                <span className="note">Optional. Left empty, renters see {listing.gpu}.</span>
              </label>
              <label className="field">
                <span>Price per hour</span>
                <span className="with-unit">
                  <input
                    type="number"
                    min="0.6"
                    step="any"
                    inputMode="decimal"
                    value={price}
                    onChange={(event) => setPrice(event.target.value)}
                  />
                  <span>{priceOk ? `ADA · ${ada(perMinute(hourly))} per minute` : "ADA"}</span>
                </span>
                <span className="note">Applies to new rentals. Sessions already running keep their price.</span>
              </label>
              <label className="field">
                <span>Longest rental</span>
                <select value={maxMinutes} onChange={(event) => setMaxMinutes(Number(event.target.value))}>
                  {[...new Set([...RENTALS, maxMinutes])]
                    .sort((a, b) => a - b)
                    .map((minutes) => (
                      <option key={minutes} value={minutes}>
                        {duration(minutes)}
                      </option>
                    ))}
                </select>
              </label>
              <div className="switch" role="radiogroup" aria-label="Availability">
                <label className={paused ? undefined : "chosen"}>
                  <input type="radio" name={`${heading}-paused`} checked={!paused} onChange={() => setPaused(false)} />
                  Available
                </label>
                <label className={paused ? "chosen" : undefined}>
                  <input type="radio" name={`${heading}-paused`} checked={paused} onChange={() => setPaused(true)} />
                  Paused
                </label>
              </div>
              <p className="note">
                Paused: nobody can rent it, and your agent keeps running. A session that is running plays on to
                its end.
              </p>
            </fieldset>
            <div className="actions">
              <span className="glow" style={{ flex: 1 }}>
                <button
                  type="button"
                  className="btn primary big wide"
                  onClick={save}
                  disabled={busy !== "idle" || (wallet !== undefined && (!changed || !priceOk))}
                >
                  {busy === "signing"
                    ? "Approve in your wallet"
                    : busy === "saving"
                      ? "Saving"
                      : wallet === undefined
                        ? "Connect wallet"
                        : "Sign & save"}
                </button>
              </span>
            </div>
            {done && !changed && (
              <p className="note good" role="status" style={{ marginTop: 14 }}>
                Saved. Buyers see it now, and your agent takes it up on its next look, without a restart.
              </p>
            )}
            {problem && <p className="problem">{problem}</p>}
            <p className="note" style={{ marginTop: 14 }}>
              Opening hours and the agent&apos;s funds are on{" "}
              <Link href={`/sell/${encodeURIComponent(listing.id)}`}>the machine&apos;s setup page</Link>.
            </p>
          </section>
        </div>
      </div>

      <div className="manage-grid">
        <section className="panel" aria-label="Hardware and games">
          <h3>Hardware &amp; games</h3>
          <p className="readonly">Detected by your agent. Not editable here.</p>
          <dl className="stats two" style={{ marginTop: 16 }}>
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
              <dt>Location</dt>
              <dd>
                {listing.city}, {listing.country}
              </dd>
            </div>
          </dl>
          {listing.games.length > 0 && (
            <ul className="chips" style={{ marginTop: 14 }}>
              {listing.games.map((game) => (
                <li key={game}>{game}</li>
              ))}
            </ul>
          )}
          <p className="note" style={{ marginTop: 14 }}>
            To add a game: install it with Steam on the PC while no buyer is on it. The agent adds it to this
            list by itself, within ten minutes.
          </p>
        </section>

        <section className="panel" aria-label="Payout address">
          <h3>Payout address</h3>
          <p className="readonly">Fixed when you onboarded the machine. Not editable here.</p>
          <p className="address">{listing.seller}</p>
          <details className="more">
            <summary>To change it, re-onboard the machine</summary>
            <ol className="howto">
              <li>Pause the machine here and let a running session end.</li>
              <li>
                On the PC, stop the agent and remove its key and state: <code>agent\.env.local</code> and{" "}
                <code>agent\.agent-state.json</code>. The agent was bound to this address through that key.
              </li>
              <li>
                Run the setup again. It makes a new key, which is a new listing, and prints a new link: open it
                with the wallet you want to be paid to and sign.
              </li>
            </ol>
            <p className="note">This listing then stays offline; its earnings so far are already in your wallet.</p>
          </details>
        </section>
      </div>

      <section className="panel" aria-label="Earnings">
        <div className="manage-head">
          <h3>Earnings</h3>
          <p className="earned mono">{ada(machine.earned)} ADA</p>
        </div>
        {machine.claims.length === 0 ? (
          <p className="muted">No session has been paid out yet. Each claim shows here with its transaction.</p>
        ) : (
          <div className="table-wrap">
            <table className="txs">
              <thead>
                <tr>
                  <th scope="col">Claimed</th>
                  <th scope="col">Minutes</th>
                  <th scope="col">To you</th>
                  <th scope="col">Transaction</th>
                </tr>
              </thead>
              <tbody>
                {machine.claims.map((claim) => (
                  <tr key={claim.lockTxHash}>
                    <td>{day(claim.at)}</td>
                    <td className="mono">{claim.minutes}</td>
                    <td className="mono">{ada(claim.lovelace)} ADA</td>
                    <td>
                      <a href={explorerTx(network, claim.claimTx)} target="_blank" rel="noreferrer" className="mono">
                        {shorten(claim.claimTx, 8, 6)} ↗
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">
                    Total · {machine.claims.length} {machine.claims.length === 1 ? "session" : "sessions"}
                  </th>
                  <td className="mono">{machine.claims.reduce((sum, claim) => sum + claim.minutes, 0)}</td>
                  <td className="mono">{ada(machine.earned)} ADA</td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
        )}
        <p className="note" style={{ marginTop: 12 }}>
          What each claim paid you after the protocol fee, straight to your wallet. A rental from your own wallet
          is not counted.
        </p>
      </section>
    </article>
  );
}

/** What a seller sets, out of a listing. */
const termsOf = ({ name, title, pricePerMinute, maxMinutes, paused }: Listing) => ({
  name,
  title,
  pricePerMinute,
  maxMinutes,
  paused,
});
