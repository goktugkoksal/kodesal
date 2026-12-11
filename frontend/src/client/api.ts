import type { Invite, SessionAnswer } from "@/server/relay";
import type { Session } from "@/server/sessions";

export type { Invite, SessionAnswer };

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

export const endSession = (lockTxHash: string, signature: string) =>
  call<SessionAnswer>(`/api/sessions/${lockTxHash}/end`, { signature });

/** The buyer's invite to the stream; `signature` is the session key's over `at`. */
export const fetchInvite = (lockTxHash: string, at: number, signature: string) =>
  call<Invite>(`/api/sessions/${lockTxHash}/invite`, { at, signature });
