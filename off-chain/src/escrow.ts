import { addressToData, SETTINGS_TOKEN_NAME } from "@contracts-library/meshjs";
import {
  applyParamsToScript,
  BuiltTx,
  Data,
  deserializeAddress,
  deserializeDatum,
  guard,
  hexToString,
  IFetcher,
  ISubmitter,
  mConStr0,
  mConStr1,
  minCoin,
  NetworkInput,
  output,
  PartEntry,
  PlutusScript,
  referenceInput,
  resolveScriptHash,
  serializeAddressObj,
  spend,
  stringToHex,
  TxBuilder,
  TxWallet,
  UTxO,
  validity,
} from "@meshsdk/core";

import { bundledBlueprint, findValidator, LANGUAGE_VERSION } from "./contract.js";
import { type EscrowRef, verifyReceipt } from "./receipt.js";
import {
  fetchSettingsUtxo,
  fieldsOf,
  MAX_FEE_BPS,
  type ParsedData,
  readProtocolSettings,
  settingsAddressOf,
} from "./settings.js";

// Off-chain side of the pay-per-minute escrow (on-chain/validators/escrow.ak).
//
//   lock    the buyer locks price × max minutes, with the session public key
//   claim   the seller's agent closes the session with the buyer's latest
//           receipt: seller, treasury and buyer are paid in one transaction
//   refund  after the deadline, anyone returns everything to the buyer
//
// Framework-agnostic and browser-safe, like the rest of the package root: the
// frontend builds `lock` with a CIP-30 wallet, the agent builds `claim` with
// its hot wallet.

/** The escrow's inline datum, mirroring the Aiken `EscrowDatum`. */
export type EscrowDatum = {
  /** Where refunds and the unused remainder go, in bech32. */
  buyer: string;
  /** Where the payout goes, in bech32. */
  seller: string;
  /** The buyer's session public key: 32 bytes in hex. */
  sessionVk: string;
  /** Key hash of the seller agent's hot wallet: 28 bytes in hex. */
  claimKey: string;
  /** Lovelace per minute. */
  pricePerMinute: bigint;
  /** Upper bound of the locked time. */
  maxMinutes: number;
  /** POSIX milliseconds. Before it only `claim` works, after it only `refund`. */
  deadline: number;
  /** Off-chain listing id (informational). */
  listingId: string;
};

/** How the locked lovelace is split on `claim`. */
export type Payouts = {
  sellerAmount: bigint;
  fee: bigint;
  refund: bigint;
};

/** Time the seller has to submit `claim` after the session can last end. */
export const DEFAULT_GRACE_MS = 30 * 60_000;

/**
 * How long a `claim` transaction stays valid once built. The validator only
 * asks that it ends before the deadline, but the ledger must also be able to
 * turn the bound into a time, which it can only do a limited way ahead: 36
 * hours on the public networks, a few minutes on a local devnet with short
 * epochs. Three minutes fits both, and keeps a stuck transaction from landing
 * much later.
 */
export const CLAIM_TTL_MS = 3 * 60_000;

const isHex = (value: string, bytes: number) =>
  new RegExp(`^[0-9a-f]{${2 * bytes}}$`, "i").test(value);

/** The latest sensible deadline of a session locked at `now`. */
export function defaultDeadline(maxMinutes: number, now = Date.now()): number {
  return now + maxMinutes * 60_000 + DEFAULT_GRACE_MS;
}

/**
 * The split the validator enforces, with the same arithmetic:
 * `used = minutes × price`, `fee = used × fee_bps / 10000` rounded down. Throws
 * for anything the validator would refuse, so a bad claim fails before a
 * transaction is built.
 */
export function payouts(
  locked: bigint,
  pricePerMinute: bigint,
  minutes: number,
  feeBps: number,
): Payouts {
  if (!Number.isInteger(minutes) || minutes <= 0) {
    throw new Error("The minutes claimed must be a whole number above 0");
  }
  if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > MAX_FEE_BPS) {
    throw new Error(`The fee must be from 0 to ${MAX_FEE_BPS} basis points`);
  }
  const used = BigInt(minutes) * pricePerMinute;
  if (used > locked) {
    throw new Error("The locked value does not cover the minutes claimed");
  }
  const fee = (used * BigInt(feeBps)) / 10_000n;
  return { sellerAmount: used - fee, fee, refund: locked - used };
}

/** Encode the datum as the Aiken `EscrowDatum`, field for field. */
export function escrowDatumToData(datum: EscrowDatum): Data {
  if (!isHex(datum.sessionVk, 32)) {
    throw new Error("The session key must be 32 bytes in hex");
  }
  if (!isHex(datum.claimKey, 28)) {
    throw new Error("The claim key must be a 28-byte key hash in hex");
  }
  if (datum.pricePerMinute <= 0n) {
    throw new Error("The price per minute must be above 0");
  }
  if (!Number.isInteger(datum.maxMinutes) || datum.maxMinutes <= 0) {
    throw new Error("The maximum minutes must be a whole number above 0");
  }
  if (!Number.isSafeInteger(datum.deadline) || datum.deadline <= 0) {
    throw new Error("The deadline must be a time in POSIX milliseconds");
  }
  return mConStr0([
    addressToData(datum.buyer),
    addressToData(datum.seller),
    datum.sessionVk,
    datum.claimKey,
    datum.pricePerMinute,
    BigInt(datum.maxMinutes),
    BigInt(datum.deadline),
    stringToHex(datum.listingId),
  ]);
}

const bytesOf = (data: ParsedData | undefined, what: string): string => {
  if (data === undefined || !("bytes" in data)) {
    throw new Error(`The escrow datum has no ${what}`);
  }
  return data.bytes;
};

const intOf = (data: ParsedData | undefined, what: string): bigint => {
  if (data === undefined || !("int" in data)) {
    throw new Error(`The escrow datum has no ${what}`);
  }
  return BigInt(data.int);
};

/** Decode an escrow datum from its CBOR. Throws if it is not an `EscrowDatum`. */
export function escrowDatumFromCbor(cbor: string, networkId: number): EscrowDatum {
  const data = deserializeDatum<ParsedData>(cbor);
  const fields = fieldsOf(data, 0);
  if (fields === undefined || fields.length !== 8) {
    throw new Error("Not an escrow datum");
  }
  const [buyer, seller, sessionVk, claimKey, price, maxMinutes, deadline, listingId] =
    fields;
  return {
    buyer: serializeAddressObj(buyer as never, networkId),
    seller: serializeAddressObj(seller as never, networkId),
    sessionVk: bytesOf(sessionVk, "session key"),
    claimKey: bytesOf(claimKey, "claim key"),
    pricePerMinute: intOf(price, "price"),
    maxMinutes: Number(intOf(maxMinutes, "maximum minutes")),
    deadline: Number(intOf(deadline, "deadline")),
    listingId: hexToString(bytesOf(listingId, "listing id")),
  };
}

/** The compiled, unparameterised escrow validator from the bundled blueprint. */
function escrowCompiledCode(): string {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint was bundled into this build. Build the on-chain component " +
        "(its `just build` writes ../blueprint/plutus.json), then run the " +
        "off-chain `just build`.",
    );
  }
  return findValidator(bundledBlueprint, "escrow.spend");
}

export type EscrowProvider = IFetcher & ISubmitter;

export type EscrowContractInput = {
  /**
   * Reads chain state and submits. Give a MeshWallet the same provider
   * object: its UTxO reads are cached, and a submit through this provider
   * clears that cache.
   */
  provider: EscrowProvider;
  /** "preprod", "mainnet", or a devnet's `customNetwork(...)`. */
  network: NetworkInput;
  /** The wallet that pays, gets the change, and signs. */
  wallet: TxWallet;
  /**
   * Policy id of the Settings NFT (see `SettingsContract.deploy`). It is the
   * parameter of the escrow script, so each Settings instance has its own
   * escrow address.
   */
  settingsPolicyId: string;
};

export type LockParams = {
  /** Where the seller is paid, in bech32. */
  seller: string;
  /** Key hash of the seller agent's hot wallet, published with the listing. */
  claimKey: string;
  /** The session public key generated for this rental (`generateSessionKey`). */
  sessionVk: string;
  /** Lovelace per minute: the listing price. */
  pricePerMinute: bigint;
  /** How many minutes to lock funds for. */
  maxMinutes: number;
  /** Off-chain listing id. */
  listingId: string;
  /** Where refunds go. Default: the wallet's change address. */
  buyer?: string;
  /** POSIX milliseconds. Default: now + max minutes + 30 minutes. */
  deadline?: number;
};

export type ClaimParams = {
  /** The escrow UTxO (see `getEscrowUtxo`). */
  escrowUtxo: UTxO;
  /** Cumulative minutes on the buyer's latest receipt. */
  minutes: number;
  /** The buyer's signature of that receipt, 64 bytes in hex. */
  signature: string;
};

export class EscrowContract {
  private readonly provider: EscrowProvider;
  private readonly wallet: TxWallet;
  private readonly builder: TxBuilder;

  /** The escrow script with the Settings policy applied. */
  readonly script: PlutusScript;
  readonly scriptHash: string;
  /** Where escrow UTxOs are locked. */
  readonly address: string;
  readonly settingsPolicyId: string;
  /** Where the Settings UTxO lives. */
  readonly settingsAddress: string;
  /** Asset unit of the Settings NFT. */
  readonly settingsUnit: string;

  constructor(input: EscrowContractInput) {
    if (!isHex(input.settingsPolicyId, 28)) {
      throw new Error("The Settings policy id must be 28 bytes in hex");
    }
    this.provider = input.provider;
    this.wallet = input.wallet;
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
    this.settingsPolicyId = input.settingsPolicyId;

    this.script = {
      code: applyParamsToScript(escrowCompiledCode(), [input.settingsPolicyId]),
      version: LANGUAGE_VERSION,
    };
    this.scriptHash = resolveScriptHash(this.script.code, LANGUAGE_VERSION);
    this.address = this.builder.scriptAddress(this.script);
    this.settingsAddress = settingsAddressOf(input.settingsPolicyId, this.networkId);
    this.settingsUnit = input.settingsPolicyId + SETTINGS_TOKEN_NAME;
  }

  get networkId(): number {
    return this.builder.network.networkId;
  }

  /**
   * Build the transaction that locks `pricePerMinute × maxMinutes` lovelace
   * at the escrow address. No validator runs here: the seller's agent checks
   * the datum before it starts serving. Returns the built, UNSIGNED
   * transaction: `await built.sign()`, then `await built.submit()`. The
   * receipts of the session are signed for the escrow output of this
   * transaction (see `escrowRefOf`).
   */
  lock = async (params: LockParams): Promise<BuiltTx> => {
    const { changeAddress } = await this.builder.readPayer(this.wallet);
    const datum: EscrowDatum = {
      buyer: params.buyer ?? changeAddress,
      seller: params.seller,
      sessionVk: params.sessionVk,
      claimKey: params.claimKey,
      pricePerMinute: params.pricePerMinute,
      maxMinutes: params.maxMinutes,
      deadline: params.deadline ?? defaultDeadline(params.maxMinutes),
      listingId: params.listingId,
    };
    return this.builder.build(
      output({
        address: this.address,
        value: { lovelace: datum.pricePerMinute * BigInt(datum.maxMinutes) },
        datum: { type: "inline", data: escrowDatumToData(datum) },
        label: "escrow",
      }),
      { payer: this.wallet },
    );
  };

  /**
   * Build the transaction that closes a session with the buyer's receipt for
   * `minutes`: the seller gets the amount used minus the protocol fee, the
   * treasury the fee, the buyer the rest. The wallet must hold the datum's
   * claim key, since only that key may claim. Checks everything the validator
   * checks first, so a claim that cannot succeed fails here with a reason.
   * Returns the built, UNSIGNED transaction.
   *
   * A payout below the minimum an output must hold is topped up from the
   * wallet; the validator only requires "at least".
   */
  claim = async (params: ClaimParams): Promise<BuiltTx> => {
    const { escrowUtxo, minutes, signature } = params;
    const datum = this.readDatum(escrowUtxo);
    const now = Date.now();
    if (now >= datum.deadline - 1) {
      throw new Error("The deadline has passed: only a refund is possible now");
    }
    if (!Number.isInteger(minutes) || minutes <= 0 || minutes > datum.maxMinutes) {
      throw new Error(`The minutes claimed must be from 1 to ${datum.maxMinutes}`);
    }
    const receipt = { escrowRef: escrowRefOf(escrowUtxo), minutes };
    if (!verifyReceipt(datum.sessionVk, receipt, signature)) {
      throw new Error("The receipt signature does not match the session key");
    }

    const settingsUtxo = await this.getSettingsUtxo();
    const { feeBps, treasury } = readProtocolSettings(settingsUtxo, this.networkId);
    const { sellerAmount, fee, refund } = payouts(
      lovelaceOf(escrowUtxo),
      datum.pricePerMinute,
      minutes,
      feeBps,
    );
    const { params: protocol } = await this.builder.chain();
    const pay = (address: string, lovelace: bigint, label: string): PartEntry => {
      if (lovelace === 0n) return null;
      const exact = output({ address, value: { lovelace }, label });
      const minimum = minCoin(exact, protocol);
      return lovelace >= minimum
        ? exact
        : output({ address, value: { lovelace: minimum }, label });
    };

    return this.builder.build(
      [
        spend.plutus({
          utxo: escrowUtxo,
          script: this.script,
          redeemer: { data: mConStr0([BigInt(minutes), signature]) },
          label: "escrow",
        }),
        referenceInput({ utxo: settingsUtxo, label: "settings" }),
        guard.pubKey({ keyHash: datum.claimKey }),
        pay(datum.seller, sellerAmount, "seller"),
        pay(treasury, fee, "treasury"),
        pay(datum.buyer, refund, "buyer"),
        // The validator needs the validity range to end before the deadline.
        validity({ until: Math.min(datum.deadline - 1, now + CLAIM_TTL_MS) }),
      ],
      { payer: this.wallet },
    );
  };

  /**
   * Build the transaction that returns the whole escrow to the buyer. Only
   * valid after the deadline; any wallet can submit it. Returns the built,
   * UNSIGNED transaction.
   */
  refund = async (escrowUtxo: UTxO): Promise<BuiltTx> => {
    const datum = this.readDatum(escrowUtxo);
    return this.builder.build(
      [
        spend.plutus({
          utxo: escrowUtxo,
          script: this.script,
          redeemer: { data: mConStr1([]) },
          label: "escrow",
        }),
        // One output with the whole locked value, as the validator requires.
        output({
          address: datum.buyer,
          value: escrowUtxo.output.amount,
          label: "buyer",
        }),
        // The validator needs the validity range to start after the deadline.
        validity({ from: datum.deadline + 1 }),
      ],
      { payer: this.wallet },
    );
  };

  /**
   * The escrow output of a `lock` transaction, while it is locked: undefined
   * before the transaction is on-chain, and again once the escrow is claimed
   * or refunded.
   */
  getEscrowUtxo = async (txHash: string): Promise<UTxO | undefined> => {
    // Looked up among the unspent outputs at the script address: a
    // transaction's own outputs are still served after they are spent.
    const utxos = await this.getEscrowUtxos();
    return utxos.find((utxo) => utxo.input.txHash === txHash);
  };

  /** Every escrow currently locked at the script address. */
  getEscrowUtxos = async (): Promise<UTxO[]> => {
    return this.provider.fetchAddressUTxOs(this.address);
  };

  /** The Settings UTxO the escrow reads the fee and treasury from. */
  getSettingsUtxo = async (): Promise<UTxO> => {
    return fetchSettingsUtxo(this.provider, this.settingsPolicyId, this.networkId);
  };

  /** Decode the datum of an escrow UTxO. */
  readDatum = (escrowUtxo: UTxO): EscrowDatum => {
    const cbor = escrowUtxo.output.plutusData;
    if (cbor === undefined) throw new Error("The escrow UTxO has no inline datum");
    return escrowDatumFromCbor(cbor, this.networkId);
  };
}

/** The reference receipts are signed for: the escrow UTxO itself. */
export function escrowRefOf(escrowUtxo: UTxO): EscrowRef {
  return {
    txHash: escrowUtxo.input.txHash,
    outputIndex: escrowUtxo.input.outputIndex,
  };
}

/** Lovelace held by a UTxO. */
export function lovelaceOf(utxo: UTxO): bigint {
  const lovelace = utxo.output.amount.find((asset) => asset.unit === "lovelace");
  return BigInt(lovelace?.quantity ?? "0");
}

/**
 * The claim key of an agent's hot wallet: the payment key hash of its
 * address, as listings publish it and escrow datums carry it.
 */
export function claimKeyOf(agentAddress: string): string {
  return deserializeAddress(agentAddress).pubKeyHash;
}

/**
 * The payment key hash of an address: what says whose it is. Two addresses
 * of one wallet can differ in their staking part and still share it.
 * Undefined for a script address and for anything that is not an address.
 */
export function paymentKeyOf(address: string): string | undefined {
  try {
    return deserializeAddress(address).pubKeyHash || undefined;
  } catch {
    return undefined;
  }
}

/** Whether two addresses are paid to the same payment key. */
export function sameWallet(one: string, other: string): boolean {
  if (one === other) return true;
  const key = paymentKeyOf(one);
  return key !== undefined && key === paymentKeyOf(other);
}
