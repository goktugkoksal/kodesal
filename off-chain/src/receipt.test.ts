import { describe, expect, it } from "vitest";

import {
  encodeReceipt,
  generateSessionKey,
  sessionPublicKey,
  signReceipt,
  verifyReceipt,
} from "./receipt.js";

// The same vectors as the Aiken tests in on-chain/validators/escrow.ak. The
// keys are the published RFC 8032 section 7.1 test keys ("TEST 1" and
// "TEST 2"). ed25519 signatures are deterministic, so signing here must give
// exactly the bytes the validator's tests verify.
const SESSION_SECRET =
  "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60";
const SESSION_VK =
  "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a";
const OTHER_SECRET =
  "4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb";
const OTHER_VK =
  "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c";

const ESCROW_REF = { txHash: "11".repeat(32), outputIndex: 0 };
const OTHER_ESCROW_REF = { txHash: "22".repeat(32), outputIndex: 1 };

const RECEIPT_90_BYTES =
  "d8799fd8799f5820111111111111111111111111111111111111111111111111111111111111111100ff185aff";

const SIGNATURES: Record<number, string> = {
  0: "0577efb058819d2a6215fc4a0961193cd293e9e71737a95a2e9c22f13ed3f45a89a3cd6740c26a00efb26aa7ecd8991112b252986ee25b764ba70f4247e94708",
  1: "bf3f6076f784a9885f09571c94f0bbfba5bbf05079f52baeacf1e37805dc28038c6ae5ab8c82a1a63128646b594b7a3ead8f219feb97af3b8c5d2b49f8a8a201",
  90: "9c9c4780fcae1ea68af09b8daa9c707ec5debe5401b8e7b8fa71a21ca8f0ca115e9ed833f7e67d0b7ccd5391b20962e20ddb82ae67c16156b6a82798da91200a",
  180: "40484af0413f61a5256812a643ac776af5ba85d15036b7989d3ae4f7f6cc7b7cd2da337fd595775d5325d194e8327636cc5874f46ac32f7282abe5dd9ae31d0f",
};

const SIG_90_OTHER_KEY =
  "76da673695140bde94da62cf9ec82b85ace21140ba956ab87ca2b7ed8a87ce1e7908f2495d79a75fc6514731475f90bb6331d3cd0acc77f1e059bf35ce9bdf09";

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

describe("receipt encoding", () => {
  it("serialises a receipt to the bytes Aiken's cbor.serialise gives", () => {
    const bytes = encodeReceipt({ escrowRef: ESCROW_REF, minutes: 90 });
    expect(hex(bytes)).toBe(RECEIPT_90_BYTES);
  });

  it("encodes integers in the shortest CBOR form at every size boundary", () => {
    const tail = (minutes: number, outputIndex = 0) =>
      hex(
        encodeReceipt({
          escrowRef: { txHash: ESCROW_REF.txHash, outputIndex },
          minutes,
        }),
      ).slice(16 + 64);
    expect(tail(0)).toBe("00ff00ff");
    expect(tail(23)).toBe("00ff17ff");
    expect(tail(24)).toBe("00ff1818ff");
    expect(tail(255)).toBe("00ff18ffff");
    expect(tail(256)).toBe("00ff190100ff");
    expect(tail(65_535)).toBe("00ff19ffffff");
    expect(tail(65_536)).toBe("00ff1a00010000ff");
    expect(tail(1, 300)).toBe("19012cff01ff");
  });

  it("rejects a malformed receipt instead of signing something else", () => {
    const encode = (txHash: string, outputIndex: number, minutes: number) => () =>
      encodeReceipt({ escrowRef: { txHash, outputIndex }, minutes });
    expect(encode("11".repeat(31), 0, 90)).toThrow(/32 bytes/);
    expect(encode("zz".repeat(32), 0, 90)).toThrow(/32 bytes/);
    expect(encode(ESCROW_REF.txHash, -1, 90)).toThrow(/output index/);
    expect(encode(ESCROW_REF.txHash, 0, -1)).toThrow(/minutes/);
    expect(encode(ESCROW_REF.txHash, 0, 1.5)).toThrow(/minutes/);
  });
});

describe("receipt signatures", () => {
  it("derives the session public key the datum carries", () => {
    expect(sessionPublicKey(SESSION_SECRET)).toBe(SESSION_VK);
    expect(sessionPublicKey(OTHER_SECRET)).toBe(OTHER_VK);
  });

  it.each([0, 1, 90, 180])(
    "reproduces the Aiken signature vector for %i minutes",
    (minutes) => {
      const receipt = { escrowRef: ESCROW_REF, minutes };
      expect(signReceipt(SESSION_SECRET, receipt)).toBe(SIGNATURES[minutes]);
      expect(verifyReceipt(SESSION_VK, receipt, SIGNATURES[minutes]!)).toBe(true);
    },
  );

  it("reproduces the vector signed with the other key", () => {
    const receipt = { escrowRef: ESCROW_REF, minutes: 90 };
    expect(signReceipt(OTHER_SECRET, receipt)).toBe(SIG_90_OTHER_KEY);
    expect(verifyReceipt(OTHER_VK, receipt, SIG_90_OTHER_KEY)).toBe(true);
  });

  it("refuses a signature for other minutes, another key or another escrow", () => {
    const receipt = { escrowRef: ESCROW_REF, minutes: 90 };
    expect(verifyReceipt(SESSION_VK, receipt, SIGNATURES[180]!)).toBe(false);
    expect(verifyReceipt(SESSION_VK, receipt, SIG_90_OTHER_KEY)).toBe(false);
    expect(verifyReceipt(OTHER_VK, receipt, SIGNATURES[90]!)).toBe(false);
    expect(
      verifyReceipt(
        SESSION_VK,
        { escrowRef: OTHER_ESCROW_REF, minutes: 90 },
        SIGNATURES[90]!,
      ),
    ).toBe(false);
  });

  it("returns false for a malformed signature or key rather than throwing", () => {
    const receipt = { escrowRef: ESCROW_REF, minutes: 90 };
    expect(verifyReceipt(SESSION_VK, receipt, "00")).toBe(false);
    expect(verifyReceipt("00", receipt, SIGNATURES[90]!)).toBe(false);
    expect(verifyReceipt(SESSION_VK, receipt, "not hex")).toBe(false);
  });

  it("generates a fresh key pair whose receipts verify", () => {
    const a = generateSessionKey();
    const b = generateSessionKey();
    expect(a.secretKey).toMatch(/^[0-9a-f]{64}$/);
    expect(a.publicKey).toMatch(/^[0-9a-f]{64}$/);
    expect(a.secretKey).not.toBe(b.secretKey);
    expect(sessionPublicKey(a.secretKey)).toBe(a.publicKey);

    const receipt = { escrowRef: ESCROW_REF, minutes: 7 };
    const signature = signReceipt(a.secretKey, receipt);
    expect(verifyReceipt(a.publicKey, receipt, signature)).toBe(true);
    expect(verifyReceipt(b.publicKey, receipt, signature)).toBe(false);
  });
});
