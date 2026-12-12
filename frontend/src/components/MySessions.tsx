"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import * as api from "@/client/api";
import { storedSessions } from "@/client/session-key";
import type { Session } from "@/server/sessions";
import { ada } from "@/shared/units";

import { StateCard } from "./ui";

type Row = { lockTxHash: string; title: string | undefined; session: Session | undefined };

const STATUS = {
  active: { label: "Live", kind: "live" },
  ended: { label: "Settling", kind: "in-use" },
  settled: { label: "Settled", kind: "settled" },
};

/**
 * The sessions rented from this browser. There are no accounts: a session is
 * known here because this browser keeps its key, so another browser or a
 * cleared one shows none.
 */
export function MySessions() {
  const [rows, setRows] = useState<Row[]>();

  useEffect(() => {
    let stopped = false;
    void Promise.all(
      storedSessions(localStorage).map(async ({ lockTxHash, listingId }) => {
        const [answer, listing] = await Promise.all([
          api.fetchSession(lockTxHash).catch(() => undefined),
          api.fetchListing(listingId).catch(() => undefined),
        ]);
        return { lockTxHash, title: listing && `${listing.title} · ${listing.city}`, session: answer?.session };
      }),
    ).then((found) => {
      if (stopped) return;
      const known = found.filter((row) => row.session !== undefined);
      known.sort((a, b) => (b.session?.startedAt ?? 0) - (a.session?.startedAt ?? 0));
      setRows(known);
    });
    return () => {
      stopped = true;
    };
  }, []);

  return (
    <section style={{ maxWidth: 920 }}>
      <p className="eyebrow">This browser</p>
      <h1>My sessions</h1>
      <p className="lede">
        Sessions you rented from this browser. There is no account: the browser you rent from keeps
        the session&apos;s key, so open a session here to follow or end it.
      </p>
      {rows === undefined ? (
        <div className="section">
          <StateCard label="Sessions" title="Looking for your sessions" busy />
        </div>
      ) : rows.length === 0 ? (
        <div className="section">
          <StateCard label="Nothing yet" title="No sessions in this browser" tone="empty">
            <p>Rent a machine and it shows up here, live while you play and as a receipt afterwards.</p>
            <div className="actions">
              <Link className="btn primary" href="/marketplace">
                Find a machine
              </Link>
            </div>
          </StateCard>
        </div>
      ) : (
        <ul className="session-list">
          {rows.map(({ lockTxHash, title, session }) => {
            if (session === undefined) return null;
            const status = STATUS[session.status];
            return (
              <li key={lockTxHash}>
                <Link href={`/sessions/${lockTxHash}`}>
                  <span>
                    <span className="name">{title ?? "A machine no longer listed"}</span>
                    <span className="sub" style={{ display: "block" }}>
                      {new Date(session.startedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
                    </span>
                  </span>
                  <span className="figure mono">
                    {session.minutes} of {session.maxMinutes} min · {ada(session.minutes * session.pricePerMinute)} ADA
                  </span>
                  <span className={`badge ${status.kind}`}>
                    <span className="dot" aria-hidden="true" />
                    {status.label}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
