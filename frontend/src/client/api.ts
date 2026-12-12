import type { Rating } from "kodesal-off-chain";

import type { Listing } from "@/server/listings";
import type { Invite, SessionAnswer } from "@/server/relay";
import type { OwnMachine, RatingRequest, SellerSummary, WalletSession } from "@/server/reputation";
import type { TermsRequest } from "@/server/sellers";
import type { Session } from "@/server/sessions";

export type { Invite, OwnMachine, SessionAnswer, WalletSession };

/** A refusal from the backend, with its HTTP status. */
export class BackendError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  });
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new BackendError(response.status, answer.error ?? `The server answered ${response.status}`);
  }
  return answer as T;
}

export const registerSession = (lockTxHash: string, listingId: string) =>
  call<Session>("/api/sessions", { lockTxHash, listingId });

export const fetchSession = (lockTxHash: string, checkSettlement = false) =>
  call<SessionAnswer>(`/api/sessions/${lockTxHash}${checkSettlement ? "?settlement=check" : ""}`);

export const postReceipt = (lockTxHash: string, minutes: number, signature: string) =>
  call<SessionAnswer>(`/api/sessions/${lockTxHash}/receipts`, { minutes, signature });

export const postPin = (lockTxHash: string, pin: string, signature: string) =>
  call<SessionAnswer>(`/api/sessions/${lockTxHash}/pin`, { pin, signature });

/** The size of this screen, for the machine's display to be set to; signed with the session key. */
export const postScreen = (lockTxHash: string, screen: { width: number; height: number; hz: number; scale: number }, signature: string) =>
  call<{ ok: true }>(`/api/sessions/${lockTxHash}/screen`, { ...screen, signature });

/** The game picked before renting, for the machine to start after the Steam sign-in; signed with the session key. */
export const postGame = (lockTxHash: string, appId: number, signature: string) =>
  call<{ ok: true }>(`/api/sessions/${lockTxHash}/game`, { appId, signature });

/** A refund this page submitted, for the backend to check for the settlement. */
export const noteRefund = (lockTxHash: string, txHash: string) =>
  call<SessionAnswer>(`/api/sessions/${lockTxHash}/refund`, { txHash });

export const endSession = (lockTxHash: string, signature: string) =>
  call<SessionAnswer>(`/api/sessions/${lockTxHash}/end`, { signature });

/** The buyer's invite to the stream; `signature` is the session key's over `at`. */
export const fetchInvite = (lockTxHash: string, at: number, signature: string) =>
  call<Invite>(`/api/sessions/${lockTxHash}/invite`, { at, signature });

export const fetchListing = (id: string) => call<Listing>(`/api/listings/${encodeURIComponent(id)}`);

/** Set a listing's price and hours; `terms.signature` is the seller wallet's over them. */
export const postTerms = (id: string, terms: TermsRequest) =>
  call<Listing>(`/api/listings/${encodeURIComponent(id)}/terms`, terms);

/** Everything the wallet of `buyer` rented, from any browser: its sessions on record and its escrows on-chain. */
export const fetchWalletSessions = (buyer: string) =>
  call<{ sessions: WalletSession[]; chainSeen: boolean; now: number }>(`/api/sessions?buyer=${encodeURIComponent(buyer)}`);

/** The machines the wallet of `seller` is the seller of, with what each has earned. */
export const fetchMachines = (seller: string) =>
  call<{ machines: OwnMachine[]; seller: SellerSummary | null; now: number }>(`/api/machines?seller=${encodeURIComponent(seller)}`);

/** Rate a settled session; `rating.signature` is the session key's or the buyer's wallet's. */
export const postRating = (lockTxHash: string, rating: RatingRequest) =>
  call<Rating>(`/api/sessions/${lockTxHash}/rating`, rating);
