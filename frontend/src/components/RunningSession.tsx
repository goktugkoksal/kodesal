"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

import * as api from "@/client/api";
import { storedSessions } from "@/client/session-key";
import { runningSession, type BrowserSession } from "@/shared/sessions";

/** How often the sessions of this browser are asked about again. */
const EVERY = 30_000;

/**
 * A line under the header on every page while a session rented in this
 * browser runs, with the way back to it. Absent on that session's own page.
 */
export function RunningSession() {
  const path = usePathname();
  const [running, setRunning] = useState<string>();

  useEffect(() => {
    let stopped = false;
    async function look() {
      const stored = storedSessions(localStorage);
      if (stored.length === 0) {
        if (!stopped) setRunning(undefined);
        return;
      }
      const browser = await Promise.all(
        stored.map(async ({ lockTxHash, listingId }): Promise<BrowserSession> => {
          const answer = await api.fetchSession(lockTxHash).catch(() => undefined);
          return { lockTxHash, listingId, title: null, session: answer?.session ?? null };
        }),
      );
      if (!stopped) setRunning(runningSession(browser, Date.now()));
    }
    void look();
    const timer = setInterval(() => void look(), EVERY);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [path]);

  if (running === undefined || path === `/sessions/${running}`) return null;
  return (
    <div className="running-session" role="status">
      <Link href={`/sessions/${running}`}>
        <span className="badge live">
          <span className="dot" aria-hidden="true" />
          Session running
        </span>
        <span className="open">Open →</span>
      </Link>
    </div>
  );
}
