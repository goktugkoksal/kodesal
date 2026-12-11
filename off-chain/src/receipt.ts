import { ed25519 } from "@noble/curves/ed25519";

// Usage receipts: what the buyer signs, every minute, with a throwaway session
// key, and what the escrow validator verifies on `Claim`.
//
// The signed message is the CBOR of the on-chain `Receipt` value, byte for
// byte as Aiken's `cbor.serialise` writes it. The encoder below is written out
// by hand for that one shape, so it depends on no serialisation library whose
// output could drift; receipt.test.ts pins it to the vectors of the Aiken
// tests. Browser-safe: no Node-only imports.

/** The escrow UTxO a receipt is for: the lock transaction's hash and output. */
export type EscrowRef = {
  /** Transaction hash, 32 bytes in hex. */
  txHash: string;
  outputIndex: number;
};

export type Receipt = {
  escrowRef: EscrowRef;
  /** Cumulative minutes used. */
  minutes: number;
};

/** An ed25519 key pair, each key 32 bytes in hex. */
export type SessionKey = {
  secretKey: string;
  publicKey: string;
};

const HEX = /^([0-9a-f]{2})*$/i;

function hexToBytes(hex: string): Uint8Array {
  if (!HEX.test(hex)) throw new Error("Not a hex string");
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

/** A CBOR unsigned integer (major type 0) in its shortest form. */
function cborUint(value: number, what: string): number[] {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`The ${what} must be a non-negative whole number`);
  }
  if (value < 24) return [value];
  if (value < 0x100) return [0x18, value];
  if (value < 0x10000) return [0x19, value >> 8, value & 0xff];
  if (value < 0x100000000) {
    return [
      0x1a,
      (value >>> 24) & 0xff,
      (value >>> 16) & 0xff,
      (value >>> 8) & 0xff,
      value & 0xff,
    ];
  }
  const big = BigInt(value);
  const bytes: number[] = [0x1b];
  for (let shift = 56n; shift >= 0n; shift -= 8n) {
    bytes.push(Number((big >> shift) & 0xffn));
  }
  return bytes;
}

// Plutus data: a constructor 0 is tag 121 around an indefinite-length list.
const CONSTR_0 = [0xd8, 0x79, 0x9f];
const BREAK = 0xff;
// A byte string of 32 bytes.
const BYTES_32 = [0x58, 0x20];

/**
 * The bytes a receipt is signed over:
 * `cbor.serialise(Receipt { escrow_ref: OutputReference { transaction_id,
 * output_index }, minutes })`.
 */
export function encodeReceipt(receipt: Receipt): Uint8Array {
  const { txHash, outputIndex } = receipt.escrowRef;
  if (txHash.length !== 64 || !HEX.test(txHash)) {
    throw new Error("The escrow transaction hash must be 32 bytes in hex");
  }
  return Uint8Array.from([
    ...CONSTR_0,
    ...CONSTR_0,
    ...BYTES_32,
    ...hexToBytes(txHash),
    ...cborUint(outputIndex, "output index"),
    BREAK,
    ...cborUint(receipt.minutes, "minutes"),
    BREAK,
  ]);
}

/**
 * A fresh session key pair. The secret key stays where it was generated (the
 * buyer's browser); only the public key goes into the escrow datum.
 */
export function generateSessionKey(): SessionKey {
  const secret = ed25519.utils.randomPrivateKey();
  return {
    secretKey: bytesToHex(secret),
    publicKey: bytesToHex(ed25519.getPublicKey(secret)),
  };
}

/** The public key (`session_vk` in the datum) of a session secret key. */
export function sessionPublicKey(secretKey: string): string {
  return bytesToHex(ed25519.getPublicKey(hexToBytes(secretKey)));
}

/** Sign a receipt with the session secret key. Returns the 64-byte signature in hex. */
export function signReceipt(secretKey: string, receipt: Receipt): string {
  return bytesToHex(ed25519.sign(encodeReceipt(receipt), hexToBytes(secretKey)));
}

/**
 * Whether `signature` is the session key's signature of this receipt: the
 * check the validator makes on `Claim`. Anything malformed is simply false.
 */
export function verifyReceipt(
  publicKey: string,
  receipt: Receipt,
  signature: string,
): boolean {
  try {
    if (publicKey.length !== 64 || signature.length !== 128) return false;
    return ed25519.verify(
      hexToBytes(signature),
      encodeReceipt(receipt),
      hexToBytes(publicKey),
    );
  } catch {
    return false;
  }
}
