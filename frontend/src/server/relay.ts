import {
  AGENT_REPORT_KINDS,
  isAppId,
  isScreen,
  listingNoteSigner,
  verifyAgentReport,
  verifyGame,
  verifyInviteRequest,
  verifyPin,
  verifyScreen,
  type AgentReport,
  type AgentReportKind,
  type AgentSignature,
  type Rating,
} from "kodesal-off-chain";

import type { Db } from "./db";
import { ApiError } from "./errors";
import { getListing } from "./listings";
import { isSelfRental, ratingOf, recordOf } from "./reputation";
import {
  closeSession,
  END_SIGNAL,
  REFUND_SENT,
  SETTLED_BY,
  getSession,
  latestReceipt,
  requireSession,
  type Session,
  type SignedReceipt,
} from "./sessions";

// What the buyer's page and the seller's agent tell each other besides
// receipts. The backend carries it and vouches for none of it: the buyer's
// PIN, screen and picked game are signed with the session key, the agent's reports with its claim key,
// and each side checks the other's signature again on arrival.
//
// One thing it carries is a secret: the invite that lets the buyer play in
// the browser, a link and a PIN the agent made. Everything else here can be
// read by anyone who knows a lock transaction's hash, which is public. The
// invite is kept apart from all of that and handed only to a request signed
// with the session key.

export type AgentEvent = { kind: AgentReportKind; detail: string; at: number };

export type SignedPin = { pin: string; signature: string };

/** The buyer's screen (CSS pixels, refresh rate, pixel ratio in percent) with the session key's signature over it. */
export type SignedScreen = { width: number; height: number; hz: number; scale: number; signature: string };

/** The game the buyer picked, by its Steam app id, with the session key's signature over it. */
export type SignedGame = { appId: number; signature: string };
/** The buyer's way into the stream from a browser. */
export type Invite = { url: string; pin: string };

/** What the page is told about a session. */
export type SessionAnswer = {
  session: Session;
  /** The agent's reports, oldest first. */
  events: AgentEvent[];
  /** When the buyer last sent a PIN, if they did. */
  pinSubmittedAt: number | null;
  /** What the buyer said about the session, once they rated it. */
  rating: Rating | null;
  /**
   * The session can be rated now: it has settled with the seller paid, its
   * buyer is not the machine's seller, and it has no rating yet.
   */
  rateable: boolean;
  now: number;
};

/** What the agent is told about a session. */
export type AgentView = {
  session: Session;
  receipt: SignedReceipt | null;
  pin: (SignedPin & { submittedAt: number }) | null;
  /** The size of the buyer's screen, once their page sent it. */
  screen: SignedScreen | null;
  /** The game the buyer picked, if they picked one. */
  game: SignedGame | null;
  /** The buyer's signature over the end of the session, once they ended it. */
  endSignal: string | null;
  events: AgentEvent[];
  now: number;
};

/** A signed request for the invite is good for this long around its time. */
export const INVITE_REQUEST_WINDOW_MS = 60_000;
/** An agent's clock may differ from the server's by this much. */
export const REPORT_WINDOW_MS = 5 * 60_000;
const MAX_DETAIL = 300;

function agentEvents(db: Db, lockTxHash: string): AgentEvent[] {
  return db
    .prepare(
      `SELECT kind, detail, at FROM session_events
       WHERE lock_tx_hash = ? AND kind NOT IN ('${END_SIGNAL}', '${SETTLED_BY}', '${REFUND_SENT}') ORDER BY at, rowid`,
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
  const rating = ratingOf(db, lockTxHash);
  const record = recordOf(db, lockTxHash);
  return {
    session,
    events: agentEvents(db, lockTxHash),
    pinSubmittedAt: latestPin(db, lockTxHash)?.submittedAt ?? null,
    rating: rating ?? null,
    rateable:
      rating === undefined &&
      record !== undefined &&
      record.claimed &&
      record.settledBy !== null &&
      record.minutes > 0 &&
      !isSelfRental(record),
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
    screen:
      (db.prepare("SELECT width, height, hz, scale, signature FROM screens WHERE lock_tx_hash = ?").get(lockTxHash) as
        | SignedScreen
        | undefined) ?? null,
    game:
      (db.prepare("SELECT app_id AS appId, signature FROM picks WHERE lock_tx_hash = ?").get(lockTxHash) as
        | SignedGame
        | undefined) ?? null,
    endSignal: end?.detail ?? null,
    events: agentEvents(db, lockTxHash),
    now,
  };
}

/** What an agent sends to read a session: its time and its signature over a "view" note. */
export type ViewProof = { at: number; signature: AgentSignature };

/**
 * The agent's view of a session, for the agent of the session's listing
 * alone: the request is a "view" note over the lock transaction's hash,
 * signed with that listing's claim key within five minutes of the server's
 * clock. A view holds the buyer's PIN and end signal, which nobody else is
 * owed.
 */
export async function agentViewFor(
  db: Db,
  lockTxHash: string,
  proof: ViewProof,
  now: number,
  signer: typeof listingNoteSigner = listingNoteSigner,
): Promise<AgentView> {
  const { at, signature } = proof ?? {};
  if (
    !Number.isSafeInteger(at) ||
    typeof signature?.key !== "string" ||
    typeof signature?.signature !== "string" ||
    signature.key.length > 1_000 ||
    signature.signature.length > 4_000
  ) {
    throw new ApiError(401, "An agent reads a session with x-agent-at, x-agent-key and x-agent-signature");
  }
  if (Math.abs(now - at) > REPORT_WINDOW_MS) {
    throw new ApiError(422, "The request's time is more than five minutes from the server's clock");
  }
  const claimKey = await signer({ kind: "view", at, detail: lockTxHash }, signature);
  if (claimKey === undefined) throw new ApiError(403, "The request is not signed by an agent's key");
  const view = agentView(db, lockTxHash, now);
  if (getListing(db, view.session.listingId)?.claimKey !== claimKey) {
    throw new ApiError(403, "The request is not signed with the claim key of this session's listing");
  }
  return view;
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
 * Hold the size of the buyer's screen until the agent collects it; the agent
 * puts the machine's display in the nearest mode it has. Only the holder of
 * the session key can ask that of the machine.
 */
export function submitScreen(db: Db, lockTxHash: string, request: SignedScreen, now: number): void {
  const session = requireSession(db, lockTxHash);
  const { width, height, hz, scale, signature } = request ?? {};
  const screen = { width, height, hz, scale };
  if (
    !isScreen(screen) ||
    typeof signature !== "string" ||
    !verifyScreen(session.sessionVk, lockTxHash, screen, signature)
  ) {
    throw new ApiError(422, "A screen is { width, height, hz, scale }, signed with the session key of this session");
  }
  if (session.status !== "active") {
    throw new ApiError(409, "This session is over; its machine is not set up for anyone any more");
  }
  db.prepare(
    `INSERT INTO screens (lock_tx_hash, width, height, hz, scale, signature, submitted_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (lock_tx_hash) DO UPDATE SET
       width = excluded.width, height = excluded.height, hz = excluded.hz, scale = excluded.scale,
       signature = excluded.signature, submitted_at = excluded.submitted_at`,
  ).run(lockTxHash, width, height, hz, scale, signature, now);
}

/**
 * Hold the game the buyer picked until the agent collects it. Only the holder
 * of the session key can have a game started on the machine, and which games
 * can be is for the agent to say: it ignores one that is not installed there.
 */
export function submitGame(db: Db, lockTxHash: string, request: SignedGame, now: number): void {
  const session = requireSession(db, lockTxHash);
  const { appId, signature } = request ?? {};
  if (!isAppId(appId) || typeof signature !== "string" || !verifyGame(session.sessionVk, lockTxHash, appId, signature)) {
    throw new ApiError(422, "A game is { appId }, a Steam app id, signed with the session key of this session");
  }
  if (session.status !== "active") {
    throw new ApiError(409, "This session is over; nothing is started on its machine any more");
  }
  db.prepare(
    `INSERT INTO picks (lock_tx_hash, app_id, signature, submitted_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (lock_tx_hash) DO UPDATE SET
       app_id = excluded.app_id, signature = excluded.signature, submitted_at = excluded.submitted_at`,
  ).run(lockTxHash, appId, signature, now);
}

/** The invite in an agent's report, if it is a web link and a PIN of digits. */
function parseInvite(detail: string): Invite | undefined {
  try {
    const { url, pin } = JSON.parse(detail) as Partial<Invite>;
    if (typeof url !== "string" || typeof pin !== "string") return undefined;
    // The page opens this link: nothing but a web address may get that far.
    if (!["https:", "http:"].includes(new URL(url).protocol)) return undefined;
    return /^[0-9]{4,12}$/.test(pin) ? { url, pin } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The invite of a session, for its buyer: the request carries the time it was
 * made at and the session key's signature over it. The answers do not tell a
 * stranger whether an invite exists.
 */
export function readInvite(
  db: Db,
  lockTxHash: string,
  request: { at: number; signature: string },
  now: number,
): Invite {
  const session = requireSession(db, lockTxHash);
  const { at, signature } = request ?? {};
  if (
    typeof at !== "number" ||
    typeof signature !== "string" ||
    Math.abs(now - at) > INVITE_REQUEST_WINDOW_MS ||
    !verifyInviteRequest(session.sessionVk, lockTxHash, at, signature)
  ) {
    throw new ApiError(403, "The invite is shown only to a fresh request signed with this session's key");
  }
  const invite = db
    .prepare("SELECT url, pin FROM invites WHERE lock_tx_hash = ?")
    .get(lockTxHash) as Invite | undefined;
  if (invite === undefined) throw new ApiError(404, "There is no invite for this session right now");
  return invite;
}

/**
 * Take a report from the agent of the session's listing. "refused" and
 * "ended" close the session: the agent is not serving it (any more). An
 * "invite" is kept apart; the events only show that there is one. A
 * "machine-problem" leaves the session open for the buyer to end, and takes
 * back an invite made before it.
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
  let shown = detail;
  if (kind === "invite") {
    const invite = parseInvite(detail);
    if (invite === undefined) {
      throw new ApiError(400, 'The detail of an "invite" report is JSON { url (http or https), pin (digits) }');
    }
    if (session.status !== "active") {
      throw new ApiError(409, "This session is over; nobody is invited to it any more");
    }
    db.prepare(
      `INSERT INTO invites VALUES (?, ?, ?, ?)
       ON CONFLICT (lock_tx_hash) DO UPDATE SET
         url = excluded.url, pin = excluded.pin, made_at = excluded.made_at`,
    ).run(lockTxHash, invite.url, invite.pin, at);
    shown = "";
  }
  db.prepare(
    `INSERT INTO session_events VALUES (?, ?, ?, ?)
     ON CONFLICT (lock_tx_hash, kind, at) DO NOTHING`,
  ).run(lockTxHash, kind, shown, at);
  if (kind === "machine-problem") db.prepare("DELETE FROM invites WHERE lock_tx_hash = ?").run(lockTxHash);
  if (kind === "refused" || kind === "ended") closeSession(db, lockTxHash, at);
}
