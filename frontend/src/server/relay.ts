import {
  AGENT_REPORT_KINDS,
  verifyAgentReport,
  verifyPin,
  type AgentReport,
  type AgentReportKind,
  type AgentSignature,
} from "kodesal-off-chain";

import type { Db } from "./db";
import { ApiError } from "./errors";
import { getListing } from "./listings";
import {
  closeSession,
  END_SIGNAL,
  getSession,
  latestReceipt,
  requireSession,
  type Session,
  type SignedReceipt,
} from "./sessions";

// What the buyer's page and the seller's agent tell each other besides
// receipts. The backend carries it and vouches for none of it: the buyer's
// PIN is signed with the session key, the agent's reports with its claim key,
// and each side checks the other's signature again on arrival.

export type AgentEvent = { kind: AgentReportKind; detail: string; at: number };

export type SignedPin = { pin: string; signature: string };

/** What the page is told about a session. */
export type SessionAnswer = {
  session: Session;
  /** The agent's reports, oldest first. */
  events: AgentEvent[];
  /** When the buyer last sent a PIN, if they did. */
  pinSubmittedAt: number | null;
  now: number;
};

/** What the agent is told about a session. */
export type AgentView = {
  session: Session;
  receipt: SignedReceipt | null;
  pin: (SignedPin & { submittedAt: number }) | null;
  /** The buyer's signature over the end of the session, once they ended it. */
  endSignal: string | null;
  events: AgentEvent[];
  now: number;
};

/** An agent's clock may differ from the server's by this much. */
export const REPORT_WINDOW_MS = 5 * 60_000;
const MAX_DETAIL = 300;

function agentEvents(db: Db, lockTxHash: string): AgentEvent[] {
  return db
    .prepare(
      `SELECT kind, detail, at FROM session_events
       WHERE lock_tx_hash = ? AND kind != '${END_SIGNAL}' ORDER BY at, rowid`,
    )
    .all(lockTxHash) as AgentEvent[];
}

function latestPin(db: Db, lockTxHash: string) {
  return db
    .prepare(
      `SELECT pin, signature, submitted_at AS submittedAt FROM pins
       WHERE lock_tx_hash = ? ORDER BY submitted_at DESC LIMIT 1`,
    )
    .get(lockTxHash) as (SignedPin & { submittedAt: number }) | undefined;
}

export function sessionAnswer(db: Db, lockTxHash: string, now: number): SessionAnswer | undefined {
  const session = getSession(db, lockTxHash);
  if (session === undefined) return undefined;
  return {
    session,
    events: agentEvents(db, lockTxHash),
    pinSubmittedAt: latestPin(db, lockTxHash)?.submittedAt ?? null,
    now,
  };
}

export function agentView(db: Db, lockTxHash: string, now: number): AgentView {
  const session = requireSession(db, lockTxHash);
  const end = db
    .prepare(
      `SELECT detail FROM session_events
       WHERE lock_tx_hash = ? AND kind = '${END_SIGNAL}' ORDER BY at LIMIT 1`,
    )
    .get(lockTxHash) as { detail: string } | undefined;
  return {
    session,
    receipt: latestReceipt(db, lockTxHash) ?? null,
    pin: latestPin(db, lockTxHash) ?? null,
    endSignal: end?.detail ?? null,
    events: agentEvents(db, lockTxHash),
    now,
  };
}

/**
 * Hold the PIN Moonlight showed the buyer until the agent collects it. Only
 * the holder of the session key can have a client paired with the machine.
 */
export function submitPin(db: Db, lockTxHash: string, request: SignedPin, now: number): void {
  const session = requireSession(db, lockTxHash);
  const { pin, signature } = request;
  if (
    typeof pin !== "string" ||
    typeof signature !== "string" ||
    !verifyPin(session.sessionVk, lockTxHash, pin, signature)
  ) {
    throw new ApiError(422, "A PIN is four digits, signed with the session key of this session");
  }
  if (session.status !== "active") {
    throw new ApiError(409, "This session is over; nothing can be paired for it");
  }
  db.prepare(
    `INSERT INTO pins VALUES (?, ?, ?, ?)
     ON CONFLICT (lock_tx_hash, submitted_at) DO UPDATE SET
       pin = excluded.pin, signature = excluded.signature`,
  ).run(lockTxHash, pin, signature, now);
}

/**
 * Take a report from the agent of the session's listing. "refused" and
 * "ended" close the session: the agent is not serving it (any more).
 */
export async function addAgentReport(
  db: Db,
  lockTxHash: string,
  request: AgentReport & { signature: AgentSignature },
  now: number,
  verify: typeof verifyAgentReport = verifyAgentReport,
): Promise<void> {
  const session = requireSession(db, lockTxHash);
  const { kind, detail, at, signature } = request;
  if (
    request.lockTxHash !== lockTxHash ||
    !AGENT_REPORT_KINDS.includes(kind) ||
    typeof detail !== "string" ||
    detail.length > MAX_DETAIL ||
    !Number.isSafeInteger(at) ||
    typeof signature?.key !== "string" ||
    typeof signature?.signature !== "string"
  ) {
    throw new ApiError(
      400,
      `A report is { lockTxHash, kind: ${AGENT_REPORT_KINDS.join(" | ")}, detail (at most ${MAX_DETAIL} characters), at, signature: { key, signature } }`,
    );
  }
  if (Math.abs(now - at) > REPORT_WINDOW_MS) {
    throw new ApiError(422, "The report's time is more than five minutes from the server's clock");
  }
  const listing = getListing(db, session.listingId);
  const report: AgentReport = { lockTxHash, kind, detail, at };
  if (listing === undefined || !(await verify(report, signature, listing.claimKey))) {
    throw new ApiError(403, "The report is not signed with the claim key of this session's listing");
  }
  db.prepare(
    `INSERT INTO session_events VALUES (?, ?, ?, ?)
     ON CONFLICT (lock_tx_hash, kind, at) DO NOTHING`,
  ).run(lockTxHash, kind, detail, at);
  if (kind === "refused" || kind === "ended") closeSession(db, lockTxHash, at);
}
