import {
  addressToData,
  launchParts,
  SETTINGS_TOKEN_NAME,
  settingsScriptAddress,
  settingsTypedScript,
  type Credential,
  type SettingsParams,
} from "@contracts-library/meshjs";
import {
  BuiltTx,
  Data,
  deserializeAddress,
  deserializeDatum,
  IFetcher,
  ISubmitter,
  mConStr0,
  NetworkInput,
  PlutusScript,
  resolveScriptHash,
  scriptAddress,
  serializeAddressObj,
  toMeshUtxo,
  TxBuilder,
  TxWallet,
  UTxO,
} from "@meshsdk/core";

// Protocol settings, kept in a contracts-library Settings UTxO.
//
// The fee rate and the treasury address live in the inline datum of one UTxO
// guarded by a one-shot NFT, under the library's `settings_typed` validator.
// The escrow reads that UTxO as a reference input on every `Claim`; changing
// it goes through the library's propose → delay → apply flow, so the fee can
// never change under a running session without notice.
//
// This module encodes our setting value, deploys an instance with the
// library's own transaction parts, and reads it back. Browser-safe.

/** What the escrow reads from the Settings UTxO. */
export type ProtocolSettings = {
  /** Protocol fee in basis points of the amount used (500 = 5%). */
  feeBps: number;
  /** Where the protocol fee goes, in bech32. */
  treasury: string;
};

/** A deployed Settings instance: everything derived from its parameters. */
export type SettingsInstance = {
  /** The parameters baked into the script; keep them to propose or apply later. */
  params: SettingsParams;
  script: PlutusScript;
  /** Script hash: the NFT's policy id and the parameter of the escrow script. */
  policyId: string;
  /** Where the Settings UTxO lives. */
  address: string;
  /** Asset unit of the Settings NFT (policy id + token name). */
  unit: string;
};

/** Plutus data as `deserializeDatum` returns it. */
export type ParsedData =
  | { constructor: bigint | number; fields: ParsedData[] }
  | { bytes: string }
  | { int: bigint | number }
  | { list: ParsedData[] }
  | { map: { k: ParsedData; v: ParsedData }[] };

/** The library's `SettingsDatum`, as read from the chain. */
export type ParsedSettingsDatum = {
  current: ParsedData;
  /** Whether a proposed value is waiting to be applied. */
  hasPending: boolean;
};

export const MAX_FEE_BPS = 10_000;

/** The fields of a constructor value, or undefined for any other data. */
export function fieldsOf(data: ParsedData, index: number): ParsedData[] | undefined {
  // Every object has a `constructor`, so the fields tell a constructor apart.
  if (!("fields" in data) || Number(data.constructor) !== index) return undefined;
  return data.fields;
}

function constructorFields(data: ParsedData, index: number, what: string): ParsedData[] {
  const fields = fieldsOf(data, index);
  if (fields === undefined) throw new Error(`Unexpected shape for ${what}`);
  return fields;
}

/**
 * The value stored in `SettingsDatum.current`:
 * `ProtocolSettings { params: ProtocolParams { fee_bps, treasury } }`. The
 * outer single-field constructor is the only shape `settings_typed` admits.
 */
export function protocolSettingsToData(settings: ProtocolSettings): Data {
  const { feeBps, treasury } = settings;
  if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > MAX_FEE_BPS) {
    throw new Error(
      `The fee must be a whole number of basis points from 0 to ${MAX_FEE_BPS}`,
    );
  }
  return mConStr0([mConStr0([BigInt(feeBps), addressToData(treasury)])]);
}

/** Decode `SettingsDatum.current` back into the protocol settings. */
export function protocolSettingsFromData(
  current: ParsedData,
  networkId: number,
): ProtocolSettings {
  const [params] = constructorFields(current, 0, "the protocol settings");
  const [feeBps, treasury] = constructorFields(params!, 0, "the protocol parameters");
  if (feeBps === undefined || !("int" in feeBps) || treasury === undefined) {
    throw new Error("Unexpected shape for the protocol parameters");
  }
  return {
    feeBps: Number(feeBps.int),
    treasury: serializeAddressObj(treasury as never, networkId),
  };
}

/** Decode the inline datum of a Settings UTxO. */
export function settingsDatumFromCbor(cbor: string): ParsedSettingsDatum {
  const datum = deserializeDatum<ParsedData>(cbor);
  const [current, next] = constructorFields(datum, 0, "the Settings datum");
  if (current === undefined || next === undefined) {
    throw new Error("Unexpected shape for the Settings datum");
  }
  // Option: Some is constructor 0, None is constructor 1.
  return {
    current,
    hasPending: fieldsOf(next, 0) !== undefined,
  };
}

/** The protocol settings a Settings UTxO currently holds. */
export function readProtocolSettings(
  settingsUtxo: UTxO,
  networkId: number,
): ProtocolSettings {
  const cbor = settingsUtxo.output.plutusData;
  if (cbor === undefined) {
    throw new Error("The Settings UTxO has no inline datum");
  }
  return protocolSettingsFromData(settingsDatumFromCbor(cbor).current, networkId);
}

/** The address the Settings UTxO of a policy lives at: its own script address. */
export function settingsAddressOf(policyId: string, networkId: number): string {
  return serializeAddressObj(scriptAddress(policyId), networkId);
}

/** Derive the script, policy id and address of a Settings instance. Pure. */
export function settingsInstance(
  params: SettingsParams,
  networkId: number,
): SettingsInstance {
  const script = settingsTypedScript(params);
  const policyId = resolveScriptHash(script.code, script.version);
  return {
    params,
    script,
    policyId,
    address: settingsScriptAddress(script, networkId),
    unit: policyId + params.settingsTokenName,
  };
}

export type SettingsProvider = IFetcher & ISubmitter;

export type SettingsContractInput = {
  provider: SettingsProvider;
  network: NetworkInput;
  /** The wallet that deploys: it pays, signs, and by default governs. */
  wallet: TxWallet;
};

export type DeploySettingsOptions = {
  /**
   * Minimum time, in milliseconds, between proposing a change and applying
   * it. Default: one day.
   */
  applyDelay?: number;
  /** Who may propose a change. Default: the deploying wallet's payment key. */
  proposeAuth?: Credential;
  /** Who may apply a change or close the instance. Default: the deploying wallet. */
  applyAuth?: Credential;
};

export const DEFAULT_APPLY_DELAY_MS = 24 * 60 * 60 * 1000;

/**
 * Lovelace locked in the Settings UTxO. The library's default (1.5 ADA) is
 * just under what our datum needs, and a pending proposal stores a second
 * value in the same datum, so leave room for that too.
 */
export const SETTINGS_UTXO_LOVELACE = 3_000_000n;

export class SettingsContract {
  private readonly provider: SettingsProvider;
  private readonly wallet: TxWallet;
  private readonly builder: TxBuilder;

  constructor(input: SettingsContractInput) {
    this.provider = input.provider;
    this.wallet = input.wallet;
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
  }

  get networkId(): number {
    return this.builder.network.networkId;
  }

  /**
   * Build the transaction that launches a Settings instance holding
   * `settings`: it mints the one-shot NFT and creates the Settings UTxO.
   * Returns the built, UNSIGNED transaction (`await built.sign()`, then
   * `await built.submit()`) and the instance, whose `policyId` parameterises
   * the escrow.
   */
  deploy = async (
    settings: ProtocolSettings,
    options: DeploySettingsOptions = {},
  ): Promise<{ built: BuiltTx; instance: SettingsInstance }> => {
    // The NFT is unique because minting it spends this UTxO.
    const { utxos, changeAddress } = await this.builder.readPayer(this.wallet);
    const seed = utxos[0];
    if (seed === undefined) throw new Error("No UTxOs found in wallet");

    const owner: Credential = {
      kind: "key",
      hash: deserializeAddress(changeAddress).pubKeyHash,
    };
    const applyAuth = options.applyAuth ?? owner;
    const instance = settingsInstance(
      {
        seedUtxo: { txHash: seed.txHash, outputIndex: seed.outputIndex },
        proposeAuth: options.proposeAuth ?? owner,
        applyAuth,
        applyDelay: options.applyDelay ?? DEFAULT_APPLY_DELAY_MS,
        settingsTokenName: SETTINGS_TOKEN_NAME,
      },
      this.networkId,
    );

    const built = await this.builder.build(
      launchParts({
        script: instance.script,
        seedUtxo: toMeshUtxo(seed),
        datum: {
          current: protocolSettingsToData(settings),
          next: null,
          nextApply: null,
        },
        applyAuth,
        networkId: this.networkId as 0 | 1,
        minUtxoLovelace: SETTINGS_UTXO_LOVELACE,
      }),
      { payer: this.wallet },
    );
    return { built, instance };
  };

  /** Find the Settings UTxO of a policy: the one holding its NFT. */
  find = async (policyId: string): Promise<UTxO> => {
    return fetchSettingsUtxo(this.provider, policyId, this.networkId);
  };

  /** Read the protocol settings currently in force for a policy. */
  read = async (policyId: string): Promise<ProtocolSettings> => {
    return readProtocolSettings(await this.find(policyId), this.networkId);
  };
}

/** Find the UTxO holding the Settings NFT of `policyId` at its script address. */
export async function fetchSettingsUtxo(
  provider: IFetcher,
  policyId: string,
  networkId: number,
): Promise<UTxO> {
  const unit = policyId + SETTINGS_TOKEN_NAME;
  const utxos = await provider.fetchAddressUTxOs(
    settingsAddressOf(policyId, networkId),
    unit,
  );
  const settingsUtxo = utxos.find((utxo) =>
    utxo.output.amount.some((asset) => asset.unit === unit && asset.quantity === "1"),
  );
  if (settingsUtxo === undefined) {
    throw new Error(`No Settings UTxO found for policy ${policyId}`);
  }
  return settingsUtxo;
}
