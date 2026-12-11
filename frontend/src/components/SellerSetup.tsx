"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { BackendError, fetchListing, postTerms } from "@/client/api";
import { loadLibrary, useWallet } from "@/client/wallet";
import type { Network } from "@/server/config";
import type { Listing } from "@/server/listings";
import {
  ADA,
  ada,
  duration,
  explorerTx,
  minuteOf,
  perMinute,
  presence,
  shorten,
  timeOfDay,
  toLocalMinute,
  toUtcMinute,
} from "@/shared/units";

import { chooseWallet } from "./WalletButton";

const RENTALS = [30, 60, 120, 180, 240, 480];
const REFRESH_MS = 10_000;

type Busy = "idle" | "signing" | "saving" | "building" | "funding" | "submitting";

/**
 * The seller's side of a listing. What the machine is comes from its agent;
 * here the seller connects the wallet they are paid to, sets price and
 * hours, and sends the agent the few ADA its claims cost. Saving signs the
 * terms with that wallet, and the first signature, made from the agent's
 * onboarding link, makes the wallet the listing's seller.
 */
export function SellerSetup({ initial, network, canFund }: { initial: Listing; network: Network; canFund: boolean }) {
  const { wallet, address } = useWallet();
  const [listing, setListing] = useState(initial);
  // The secret of the onboarding link, read from after the # so that it is
  // never part of a request for the page itself.
  const [token, setToken] = useState<string>();
  const offset = new Date().getTimezoneOffset();

  const [price, setPrice] = useState(initial.seller === null ? "12" : String((initial.pricePerMinute * 60) / ADA));
  const [maxMinutes, setMaxMinutes] = useState(initial.seller === null ? 180 : initial.maxMinutes);
  const [always, setAlways] = useState(initial.openFrom === initial.openTo);
  const [from, setFrom] = useState("18:00");
  const [to, setTo] = useState("23:00");
  const [funding, setFunding] = useState("10");
  const [busy, setBusy] = useState<Busy>("idle");
  const [problem, setProblem] = useState<string>();
  const [saved, setSaved] = useState<"listed" | "changed">();
  const [fundTx, setFundTx] = useState<string>();

  useEffect(() => {
    setToken(window.location.hash.slice(1) || undefined);
    if (initial.openFrom !== initial.openTo) {
      const zone = new Date().getTimezoneOffset();
      setFrom(timeOfDay(toLocalMinute(initial.openFrom, zone)));
      setTo(timeOfDay(toLocalMinute(initial.openTo, zone)));
    }
  }, [initial.openFrom, initial.openTo]);

  useEffect(() => {
    const timer = setInterval(() => {
      fetchListing(initial.id).then(setListing, () => undefined);
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [initial.id]);

  const unbound = listing.seller === null;
  const mine = !unbound && address === listing.seller;
  const mayEdit = unbound ? token !== undefined : mine;
  const hourly = Number(price);
  const fromMinute = minuteOf(from);
  const toMinute = minuteOf(to);
  const termsOk =
    Number.isFinite(hourly) && perMinute(hourly) >= 10_000 && (always || (fromMinute !== undefined && toMinute !== undefined && fromMinute !== toMinute));

  async function save() {
    if (wallet === undefined || address === undefined) return chooseWallet();
    setProblem(undefined);
    setSaved(undefined);
    try {
      setBusy("signing");
      const { signSellerTerms } = await loadLibrary();
      const terms = {
        claimKey: listing.claimKey,
        payout: address,
        listingId: listing.id,
        pricePerMinute: perMinute(hourly),
        maxMinutes,
        openFrom: always ? 0 : toUtcMinute(fromMinute!, offset),
        openTo: always ? 0 : toUtcMinute(toMinute!, offset),
        at: Date.now(),
      };
      const signature = await signSellerTerms(wallet, address, terms);
      setBusy("saving");
      setListing(await postTerms(listing.id, { ...terms, signature, token: unbound ? token : undefined }));
      setSaved(unbound ? "listed" : "changed");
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

  async function fund() {
    if (wallet === undefined) return chooseWallet();
    if (listing.agentAddress === null) return;
    setProblem(undefined);
    setFundTx(undefined);
    try {
      setBusy("building");
      const { fundAgent } = await loadLibrary();
      const built = await fundAgent({
        wallet,
        provider: "/api/chain",
        network,
        agent: listing.agentAddress,
        lovelace: BigInt(Math.round(Number(funding) * ADA)),
      });
      setBusy("funding");
      await built.sign();
      setBusy("submitting");
      await built.submit();
      setFundTx(built.txHash);
    } catch (cause) {
      setProblem(
        cause instanceof Error && cause.message
          ? `Nothing was sent. ${cause.message}`
          : "Nothing was sent: the wallet did not sign the transaction.",
      );
    } finally {
      setBusy("idle");
    }
  }

  const balance = listing.agentLovelace;

  return (
    <div className="detail">
      <article>
        <p className="back">
          <Link href="/sell">Become a seller</Link>
        </p>
        <h1>{unbound ? "Your PC, ready to list" : listing.title}</h1>
        <p className={listing.online ? "presence online" : "presence"}>
          Agent {listing.online ? "online" : "offline"}
          {!unbound && <>, shown to buyers as {presence(listing).toLowerCase()}</>}, {listing.city}, {listing.country}
        </p>
        <p className="lede">
          {unbound
            ? "The agent on the PC found the hardware and games below. Nothing here was typed in, and none of it can be changed from this page: buyers see what the machine really is."
            : "What buyers see of this machine comes from its agent and is brought up to date every ten minutes."}
        </p>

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
        </dl>

        <h2>Steam games installed</h2>
        {listing.steam.length === 0 ? (
          <p>None found. Install games with Steam on the PC and they appear here within ten minutes.</p>
        ) : (
          <ul className="games">
            {listing.steam.map((game) => (
              <li key={game.appId} title={`Steam app ${game.appId}`}>
                {game.name}
              </li>
            ))}
          </ul>
        )}

        <h2>The agent</h2>
        <dl className="specs wide">
          <dt>Claim key</dt>
          <dd className="mono" title={listing.claimKey}>
            {shorten(listing.claimKey, 16, 8)}
          </dd>
          {listing.agentAddress && (
            <>
              <dt>Address</dt>
              <dd className="mono" title={listing.agentAddress}>
                {shorten(listing.agentAddress, 16, 8)}
              </dd>
            </>
          )}
          <dt>Balance</dt>
          <dd>
            {balance === null ? "Not reported yet" : <><span className="mono">{ada(balance)}</span> ADA</>}
            {listing.lowBalance && " (low: under 5 ADA it may not be able to close a session)"}
          </dd>
          <dt>Paid to</dt>
          <dd className="mono" title={listing.seller ?? undefined}>
            {listing.seller === null ? "Nobody yet" : shorten(listing.seller, 16, 8)}
          </dd>
        </dl>
      </article>

      <aside className="rent seller-panel">
        {unbound && token === undefined ? (
          <p className="rent-body">
            This machine has no seller yet. Its agent prints a link that makes you the seller; open
            that link, or run <code>just agent onboard</code> on the PC to see it again.
          </p>
        ) : !unbound && address !== undefined && !mine ? (
          <p className="rent-body">
            This machine belongs to another wallet. Connect the wallet it pays,{" "}
            <span className="mono">{shorten(listing.seller ?? "", 10, 6)}</span>, to change it.
          </p>
        ) : (
          <div className="rent-body">
            <fieldset disabled={busy !== "idle"} className="terms">
              <legend>Price and hours</legend>
              <label className="field">
                <span>Price</span>
                <span className="with-unit">
                  <input
                    type="number"
                    min="0.6"
                    step="any"
                    inputMode="decimal"
                    value={price}
                    onChange={(event) => setPrice(event.target.value)}
                  />
                  <span>ADA / hour</span>
                </span>
              </label>
              <label className="field">
                <span>Longest rental</span>
                <select value={maxMinutes} onChange={(event) => setMaxMinutes(Number(event.target.value))}>
                  {[...new Set([...RENTALS, maxMinutes])].sort((a, b) => a - b).map((minutes) => (
                    <option key={minutes} value={minutes}>
                      {duration(minutes)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="check">
                <input type="checkbox" checked={always} onChange={(event) => setAlways(event.target.checked)} />
                For rent around the clock
              </label>
              {!always && (
                <div className="hours">
                  <label className="field">
                    <span>From</span>
                    <input type="time" value={from} onChange={(event) => setFrom(event.target.value)} />
                  </label>
                  <label className="field">
                    <span>To</span>
                    <input type="time" value={to} onChange={(event) => setTo(event.target.value)} />
                  </label>
                  <p className="fine">Your local time, every day.</p>
                </div>
              )}
            </fieldset>
            <p className="fine">
              {Number.isFinite(hourly) && hourly > 0
                ? `Billed by the minute: ${ada(perMinute(hourly))} ADA each.`
                : "Set a price per hour."}{" "}
              {unbound
                ? "Saving asks your wallet for a signature that ties this agent to your wallet's address: sessions on this PC pay that address and no other."
                : "Saving asks your wallet for a signature; nobody else can change these."}
            </p>
            <button type="button" className="button big" onClick={save} disabled={busy !== "idle" || !mayEdit || !termsOk}>
              {busy === "signing"
                ? "Waiting for your wallet"
                : busy === "saving"
                  ? "Saving"
                  : wallet === undefined
                    ? "Connect wallet to continue"
                    : unbound
                      ? "Sign and list this PC"
                      : "Sign and save"}
            </button>
            {saved !== undefined && listing.seller !== null && (
              <div className="saved" role="status">
                <p className="saved-title">{saved === "listed" ? "Your PC is listed" : "Saved"}</p>
                <p>
                  {saved === "listed"
                    ? "Buyers can rent it from the marketplace now, at "
                    : "Buyers see the new terms from now on: "}
                  <span className="mono">{ada(listing.pricePerMinute * 60)}</span> ADA per hour, up to{" "}
                  {duration(listing.maxMinutes)} at a time.
                  {listing.lowBalance && " Fund the agent below so that it can claim your earnings."}
                </p>
                <Link className="button" href={`/listings/${listing.id}`}>
                  View your listing
                </Link>
              </div>
            )}

            <fieldset disabled={busy !== "idle"} className="terms">
              <legend>Fund the agent</legend>
              <p className="fine">
                The agent pays the network fee of each claim from its own small wallet, so your
                wallet never has to be on the PC. 10 ADA lasts for many sessions.
              </p>
              <label className="field">
                <span>Send</span>
                <span className="with-unit">
                  <input
                    type="number"
                    min="2"
                    step="1"
                    inputMode="decimal"
                    value={funding}
                    onChange={(event) => setFunding(event.target.value)}
                  />
                  <span>ADA</span>
                </span>
              </label>
            </fieldset>
            <button
              type="button"
              className="button"
              onClick={fund}
              disabled={busy !== "idle" || !canFund || listing.agentAddress === null || !(Number(funding) >= 2)}
            >
              {busy === "building"
                ? "Building the transaction"
                : busy === "funding"
                  ? "Waiting for your wallet"
                  : busy === "submitting"
                    ? "Submitting"
                    : wallet === undefined
                      ? "Connect wallet to fund"
                      : `Fund agent with ${Number(funding) >= 2 ? funding : "…"} ADA`}
            </button>
            {!canFund && <p className="fine">Funding is switched off: no chain provider key is set on this site.</p>}
            {fundTx && (
              <p className="fine">
                Sent in{" "}
                <a href={explorerTx(network, fundTx)} target="_blank" rel="noreferrer" className="mono">
                  {shorten(fundTx, 10, 8)}
                </a>
                . The balance on this page follows within a minute or two.
              </p>
            )}
            {problem && <p className="problem">{problem}</p>}
          </div>
        )}
      </aside>
    </div>
  );
}
