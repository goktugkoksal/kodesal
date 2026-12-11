import { ed25519 } from "@noble/curves/ed25519";
import { checkSignature } from "@meshsdk/core";
import { Ed25519PublicKey, getPublicKeyFromCoseKey } from "@meshsdk/core-cst";

// Everything other than receipts that the buyer's browser and the seller's
// agent tell each other through the backend. The backend only carries these
// messages, so each one is signed by the party it comes from:
//
//   the buyer   signs the Moonlight pairing PIN, the request for the invite
//               to play in the browser and the end of the session with the
//               session key, the same key that signs receipts;
//   the agent   signs what it reports about a session with its claim key,
//               the key the escrow datum names (CIP-8 message signing).
//
// A signal is signed as text that starts with "cafe/", a receipt as CBOR that
// starts with byte 0xd8, so neither can be passed off as the other.

const HEX = /^([0-9a-f]{2})*$/i;
const TX_HASH = /^[0-9a-f]{64}$/;
const PIN = /^[0-9]{4}$/;

const hexToBytes = (hex: string): Uint8Array => {
  if (!HEX.test(hex)) throw new Error("Not a hex string");
  return Uint8Array.from(hex.match(/../g) ?? [], (byte) => Number.parseInt(byte, 16));
};

const bytesToHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

const text = (message: string) => new TextEncoder().encode(message);

function lock(lockTxHash: string): string {
  if (!TX_HASH.test(lockTxHash)) {
    throw new Error("The lock transaction hash must be 32 bytes in lowercase hex");
  }
  return lockTxHash;
}

function pinMessage(lockTxHash: string, pin: string): Uint8Array {
  if (!PIN.test(pin)) throw new Error("A pairing PIN is four digits");
  return text(`cafe/pin/${lock(lockTxHash)}/${pin}`);
}

const endMessage = (lockTxHash: string) => text(`cafe/end/${lock(lockTxHash)}`);

function inviteMessage(lockTxHash: string, at: number): Uint8Array {
  if (!Number.isSafeInteger(at) || at < 0) {
    throw new Error("The time of a request is a whole number of milliseconds");
  }
  return text(`cafe/invite/${lock(lockTxHash)}/${at}`);
}

function verify(publicKey: string, message: () => Uint8Array, signature: string): boolean {
  try {
    if (publicKey.length !== 64 || signature.length !== 128) return false;
    return ed25519.verify(hexToBytes(signature), message(), hexToBytes(publicKey));
  } catch {
    return false;
  }
}

/**
 * Sign the PIN Moonlight shows the buyer, for the session of a lock
 * transaction. Returns the 64-byte signature in hex.
 */
export function signPin(secretKey: string, lockTxHash: string, pin: string): string {
  return bytesToHex(ed25519.sign(pinMessage(lockTxHash, pin), hexToBytes(secretKey)));
}

/** Whether the session key signed this PIN for this session. */
export function verifyPin(
  publicKey: string,
  lockTxHash: string,
  pin: string,
  signature: string,
): boolean {
  return verify(publicKey, () => pinMessage(lockTxHash, pin), signature);
}

/** Sign "this session is over". Returns the 64-byte signature in hex. */
export function signEnd(secretKey: string, lockTxHash: string): string {
  return bytesToHex(ed25519.sign(endMessage(lockTxHash), hexToBytes(secretKey)));
}

/** Whether the session key signed the end of this session. */
export function verifyEnd(publicKey: string, lockTxHash: string, signature: string): boolean {
  return verify(publicKey, () => endMessage(lockTxHash), signature);
}

/**
 * Sign "show me the invite of this session", asked at `at` (POSIX
 * milliseconds). The time keeps an overheard request from working later.
 */
export function signInviteRequest(secretKey: string, lockTxHash: string, at: number): string {
  return bytesToHex(ed25519.sign(inviteMessage(lockTxHash, at), hexToBytes(secretKey)));
}

/** Whether the session key asked for this session's invite at that time. */
export function verifyInviteRequest(
  publicKey: string,
  lockTxHash: string,
  at: number,
  signature: string,
): boolean {
  return verify(publicKey, () => inviteMessage(lockTxHash, at), signature);
}

/**
 * What an agent reports about a session:
 *
 *   accepted        the escrow passed its checks; detail: the host to add in
 *                   Moonlight, or nothing when the buyer plays in the browser
 *   refused         it did not; detail: why
 *   invite          the buyer's way into the stream from a browser; detail:
 *                   JSON { url, pin }, a secret between agent and buyer
 *   paired          the buyer is in: Sunshine took their PIN, or their
 *                   browser joined the stream
 *   pairing-failed  it did not; detail: why
 *   ended           the agent closed the session; detail: why
 *   claimed         the claim is submitted; detail: its transaction hash
 */
export const AGENT_REPORT_KINDS = [
  "accepted",
  "refused",
  "invite",
  "paired",
  "pairing-failed",
  "ended",
  "claimed",
] as const;
export type AgentReportKind = (typeof AGENT_REPORT_KINDS)[number];

export type AgentReport = {
  lockTxHash: string;
  kind: AgentReportKind;
  detail: string;
  /** When the agent made the report: POSIX milliseconds. */
  at: number;
};

/** A CIP-8 signature: the COSE_Sign1 and the COSE_Key, both in hex. */
export type AgentSignature = { key: string; signature: string };

/** The text an agent signs for a report. */
export function agentReportMessage(report: AgentReport): string {
  return `cafe/agent/${JSON.stringify([report.lockTxHash, report.kind, report.at, report.detail])}`;
}

/** Sign a report with the agent's wallet; `address` is the wallet's own. */
export function signAgentReport(
  wallet: { signData(payload: string, address?: string): Promise<AgentSignature> },
  address: string,
  report: AgentReport,
): Promise<AgentSignature> {
  return wallet.signData(agentReportMessage(report), address);
}

/**
 * Whether the report was signed by the key whose hash is `claimKey`: the
 * agent of the listing the session belongs to. Anything malformed is false.
 */
export async function verifyAgentReport(
  report: AgentReport,
  signature: AgentSignature,
  claimKey: string,
): Promise<boolean> {
  try {
    const publicKey = getPublicKeyFromCoseKey(signature.key);
    const keyHash = Ed25519PublicKey.fromBytes(new Uint8Array(publicKey)).hash().hex();
    if (keyHash !== claimKey.toLowerCase()) return false;
    return await checkSignature(agentReportMessage(report), signature);
  } catch {
    return false;
  }
}
