use aiken/cbor
use aiken/collection/list
use aiken/crypto.{VerificationKeyHash, verify_ed25519_signature}
use aiken/fuzz
use aiken/interval.{Finite}
use aiken/math
use cardano/address.{Address}
use cardano/assets.{AssetName, PolicyId, lovelace_of}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
  ValidityRange, find_input, placeholder,
}
use contracts_library/settings/typed
use contracts_library/settings/types.{SettingsDatum}
use contracts_library/settings/utils.{get_settings_datum}

// Pay-per-minute escrow. The buyer locks `price_per_minute * max_minutes`
// lovelace and, while the session runs, signs cumulative usage receipts with a
// throwaway session key. `Claim`, submitted by the seller's agent, pays the
// seller for the minutes on the latest receipt, the protocol fee to the
// treasury, and the rest back to the buyer. After the deadline, `Refund`
// returns everything to the buyer.

// --------------------------------- TYPES --------------------------------------
// ------------------------------------------------------------------------------

/// State of one rental session. The lock transaction runs no validator, so the
/// seller's agent checks these fields before it starts serving.
pub type EscrowDatum {
  /// Where refunds and the unused remainder go.
  buyer: Address,
  /// Where the payout goes.
  seller: Address,
  /// 32-byte ed25519 public key of the buyer's session key.
  session_vk: ByteArray,
  /// Key hash of the seller agent's hot wallet. Only this key may submit
  /// `Claim`; the payout still goes to `seller`.
  claim_key: VerificationKeyHash,
  /// Lovelace per minute.
  price_per_minute: Int,
  /// Upper bound of the locked time.
  max_minutes: Int,
  /// POSIX milliseconds. Before it only `Claim` is possible, after it only
  /// `Refund`.
  deadline: Int,
  /// Off-chain listing id (informational).
  listing_id: ByteArray,
}

/// A usage receipt. The buyer signs `cbor.serialise(receipt)` with the session
/// key; the off-chain code must produce exactly the same bytes.
pub type Receipt {
  /// The escrow UTxO this receipt is for, so it can't be replayed on another.
  escrow_ref: OutputReference,
  /// Cumulative minutes used.
  minutes: Int,
}

pub type EscrowRedeemer {
  /// Close the session with the buyer's receipt for `minutes`.
  Claim { minutes: Int, signature: ByteArray }
  /// Return everything to the buyer once the deadline has passed.
  Refund
}

/// The value kept in `SettingsDatum.current` of the contracts-library Settings
/// UTxO. It is a single-field constructor because that is the only shape the
/// library's `settings_typed` validator admits.
pub type ProtocolSettings {
  params: ProtocolParams,
}

pub type ProtocolParams {
  /// Protocol fee in basis points of the amount used (500 = 5%).
  fee_bps: Int,
  /// Where the protocol fee goes.
  treasury: Address,
}

/// How the locked lovelace is split on `Claim`.
pub type Payouts {
  seller_amount: Int,
  fee: Int,
  refund: Int,
}

/// Asset name of the Settings NFT: the contracts-library default.
pub const settings_token_name: AssetName = "settings"

// ------------------------------- VALIDATOR ------------------------------------
// ------------------------------------------------------------------------------

validator escrow(settings_policy_id: PolicyId) {
  spend(
    datum: Option<EscrowDatum>,
    redeemer: EscrowRedeemer,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    expect Some(datum) = datum
    let Transaction { inputs, outputs, validity_range, extra_signatories, .. } = self
    expect Some(own_input) = find_input(inputs, own_ref)
    let own_value = own_input.output.value
    let own_script = own_input.output.address.payment_credential

    // Double-satisfaction protection: this is the only input locked by the
    // escrow script, so two escrows can never be settled by the same outputs.
    // Inputs are compared by payment credential, because the same script with
    // another stake part is still the same script.
    let is_only_escrow_input = list.count(
      inputs,
      fn(input) { input.output.address.payment_credential == own_script },
    ) == 1

    when redeemer is {
      Claim { minutes, signature } -> {
        let receipt = Receipt { escrow_ref: own_ref, minutes }
        let ProtocolParams { fee_bps, treasury } = protocol_params(
          self,
          settings_policy_id,
        )
        let Payouts { seller_amount, fee, refund } = payouts(
          lovelace_of(own_value),
          datum.price_per_minute,
          minutes,
          fee_bps,
        )
        and {
          is_only_escrow_input?,
          // Only the seller's agent may settle. The buyer holds the session
          // key, so without this they could sign a low receipt and claim first.
          list.has(extra_signatories, datum.claim_key)?,
          ends_before(validity_range, datum.deadline)?,
          (0 < minutes && minutes <= datum.max_minutes)?,
          verify_ed25519_signature(
            datum.session_vk,
            cbor.serialise(receipt),
            signature,
          )?,
          (0 <= fee_bps && fee_bps <= 10_000)?,
          // The locked lovelace covers the minutes used.
          (refund >= 0)?,
          (lovelace_paid_to(outputs, datum.seller) >= seller_amount)?,
          (lovelace_paid_to(outputs, treasury) >= fee)?,
          (lovelace_paid_to(outputs, datum.buyer) >= refund)?,
        }
      }

      Refund -> and {
          is_only_escrow_input?,
          starts_after(validity_range, datum.deadline)?,
          // One output returns the whole locked value: at least the lovelace,
          // and exactly the native tokens if the buyer locked any.
          list.any(
            outputs,
            fn(output) {
              output.address == datum.buyer && assets.match(
                output.value,
                own_value,
                >=,
              )
            },
          )?,
        }
    }
  }

  else(_) {
    fail
  }
}

/// Read the protocol settings from the Settings UTxO among the reference
/// inputs. The library helper halts unless one of them holds exactly the
/// Settings NFT and ada, with an inline `SettingsDatum`.
fn protocol_params(
  self: Transaction,
  settings_policy_id: PolicyId,
) -> ProtocolParams {
  let settings = get_settings_datum(
    self,
    settings_policy_id,
    settings_token_name,
  )
  expect ProtocolSettings { params }: ProtocolSettings = settings.current
  params
}

/// Split `locked` lovelace for `minutes` of usage. The fee is rounded down.
pub fn payouts(
  locked: Int,
  price_per_minute: Int,
  minutes: Int,
  fee_bps: Int,
) -> Payouts {
  let used = minutes * price_per_minute
  let fee = used * fee_bps / 10_000
  Payouts { seller_amount: used - fee, fee, refund: locked - used }
}

/// Total lovelace the transaction pays to exactly this address.
fn lovelace_paid_to(outputs: List<Output>, recipient: Address) -> Int {
  list.foldl(
    outputs,
    0,
    fn(output, total) {
      if output.address == recipient {
        total + lovelace_of(output.value)
      } else {
        total
      }
    },
  )
}

/// The transaction can only be included strictly before `deadline`. A range
/// with no upper bound doesn't qualify.
fn ends_before(range: ValidityRange, deadline: Int) -> Bool {
  when range.upper_bound.bound_type is {
    Finite(upper) -> upper < deadline
    _ -> False
  }
}

/// The transaction can only be included strictly after `deadline`. A range
/// with no lower bound doesn't qualify.
fn starts_after(range: ValidityRange, deadline: Int) -> Bool {
  when range.lower_bound.bound_type is {
    Finite(lower) -> lower > deadline
    _ -> False
  }
}

// --------------------------------- TESTS --------------------------------------
// ------------------------------------------------------------------------------

// ----- Fixtures

const escrow_script_hash =
  #"e5c0e5c0e5c0e5c0e5c0e5c0e5c0e5c0e5c0e5c0e5c0e5c0e5c0e5c0"

const settings_policy =
  #"5e7715e7715e7715e7715e7715e7715e7715e7715e7715e7715e7715"

const fake_settings_policy =
  #"fa4efa4efa4efa4efa4efa4efa4efa4efa4efa4efa4efa4efa4efa4e"

const buyer =
  address.from_verification_key(
    #"b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0",
  )

const seller =
  address.from_verification_key(
    #"5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e",
  )

const treasury =
  address.from_verification_key(
    #"7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e",
  )

/// Key hash of the seller agent's hot wallet.
const claim_key = #"c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1"

/// Key hash of the buyer's own wallet.
const buyer_key = #"b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0"

/// The wallet that builds and submits the transaction (the seller's agent).
const submitter =
  address.from_verification_key(
    #"a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9",
  )

const escrow_ref =
  OutputReference {
    transaction_id: #"1111111111111111111111111111111111111111111111111111111111111111",
    output_index: 0,
  }

const other_escrow_ref =
  OutputReference {
    transaction_id: #"2222222222222222222222222222222222222222222222222222222222222222",
    output_index: 1,
  }

const deadline = 1_800_000_000_000

const price_per_minute = 100_000

const max_minutes = 180

/// price_per_minute * max_minutes
const locked = 18_000_000

const fee_bps = 500

// Receipt test vectors. The session key is the RFC 8032 section 7.1 "TEST 1"
// key pair and `other_vk` is "TEST 2"; both are published, so the off-chain
// tests can reproduce every signature below.

const session_vk =
  #"d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a"

const other_vk =
  #"3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c"

/// cbor.serialise(Receipt { escrow_ref, minutes: 90 })
const receipt_90_bytes =
  #"d8799fd8799f5820111111111111111111111111111111111111111111111111111111111111111100ff185aff"

/// Receipt { escrow_ref, minutes: 90 } signed with the session key.
const sig_90 =
  #"9c9c4780fcae1ea68af09b8daa9c707ec5debe5401b8e7b8fa71a21ca8f0ca115e9ed833f7e67d0b7ccd5391b20962e20ddb82ae67c16156b6a82798da91200a"

/// Receipt { escrow_ref, minutes: 180 } signed with the session key.
const sig_180 =
  #"40484af0413f61a5256812a643ac776af5ba85d15036b7989d3ae4f7f6cc7b7cd2da337fd595775d5325d194e8327636cc5874f46ac32f7282abe5dd9ae31d0f"

/// Receipt { escrow_ref, minutes: 0 } signed with the session key.
const sig_0 =
  #"0577efb058819d2a6215fc4a0961193cd293e9e71737a95a2e9c22f13ed3f45a89a3cd6740c26a00efb26aa7ecd8991112b252986ee25b764ba70f4247e94708"

/// Receipt { escrow_ref, minutes: 1 } signed with the session key.
const sig_1 =
  #"bf3f6076f784a9885f09571c94f0bbfba5bbf05079f52baeacf1e37805dc28038c6ae5ab8c82a1a63128646b594b7a3ead8f219feb97af3b8c5d2b49f8a8a201"

/// Receipt { escrow_ref, minutes: 90 } signed with the "TEST 2" key.
const sig_90_other_key =
  #"76da673695140bde94da62cf9ec82b85ace21140ba956ab87ca2b7ed8a87ce1e7908f2495d79a75fc6514731475f90bb6331d3cd0acc77f1e059bf35ce9bdf09"

fn escrow_datum() -> EscrowDatum {
  EscrowDatum {
    buyer,
    seller,
    session_vk,
    claim_key,
    price_per_minute,
    max_minutes,
    deadline,
    listing_id: "listing-1",
  }
}

fn pay(recipient: Address, lovelace: Int) -> Output {
  Output {
    address: recipient,
    value: assets.from_lovelace(lovelace),
    datum: NoDatum,
    reference_script: None,
  }
}

fn escrow_input(ref: OutputReference, lovelace: Int) -> Input {
  Input {
    output_reference: ref,
    output: Output {
      address: address.from_script(escrow_script_hash),
      value: assets.from_lovelace(lovelace),
      datum: InlineDatum(escrow_datum()),
      reference_script: None,
    },
  }
}

/// A plain wallet input, as every real transaction has for fees.
fn wallet_input() -> Input {
  Input {
    output_reference: OutputReference {
      transaction_id: #"9999999999999999999999999999999999999999999999999999999999999999",
      output_index: 0,
    },
    output: pay(submitter, 5_000_000),
  }
}

fn protocol_settings(bps: Int) -> ProtocolSettings {
  ProtocolSettings { params: ProtocolParams { fee_bps: bps, treasury } }
}

/// A Settings UTxO as the library's validator keeps it: ada plus one NFT, with
/// an inline `SettingsDatum`.
fn settings_input(policy: PolicyId, token_name: AssetName, bps: Int) -> Input {
  Input {
    output_reference: OutputReference {
      transaction_id: #"5555555555555555555555555555555555555555555555555555555555555555",
      output_index: 0,
    },
    output: Output {
      address: address.from_script(policy),
      value: assets.from_lovelace(2_000_000)
        |> assets.add(policy, token_name, 1),
      datum: InlineDatum(
        SettingsDatum {
          current: protocol_settings(bps),
          next: None,
          next_apply: None,
        },
      ),
      reference_script: None,
    },
  }
}

/// A well-formed `Claim` transaction: signed by the claim key, with the escrow
/// input, a wallet input, the genuine Settings UTxO as reference input, and a
/// validity range that ends five minutes before the deadline. The upper bound is exclusive, as the
/// ledger presents it.
fn claim_tx(
  locked_lovelace: Int,
  bps: Int,
  outputs: List<Output>,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [escrow_input(escrow_ref, locked_lovelace), wallet_input()],
    reference_inputs: [
      settings_input(settings_policy, settings_token_name, bps),
    ],
    outputs,
    validity_range: interval.entirely_before(deadline - 300_000),
    extra_signatories: [claim_key],
  }
}

/// The correct outputs for 90 of 180 minutes at 5%:
/// used 9 ADA = 8.55 seller + 0.45 fee; 9 ADA unused goes back to the buyer.
fn outputs_90() -> List<Output> {
  [pay(seller, 8_550_000), pay(treasury, 450_000), pay(buyer, 9_000_000)]
}

fn claim_90_tx() -> Transaction {
  claim_tx(locked, fee_bps, outputs_90())
}

/// A well-formed `Refund` transaction, valid from just after the deadline.
fn refund_tx(outputs: List<Output>) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [escrow_input(escrow_ref, locked), wallet_input()],
    outputs,
    validity_range: interval.after(deadline + 1),
  }
}

/// Run the validator on `escrow_ref` with the given datum.
fn spend_with(
  datum: EscrowDatum,
  redeemer: EscrowRedeemer,
  tx: Transaction,
) -> Bool {
  escrow.spend(settings_policy, Some(datum), redeemer, escrow_ref, tx)
}

fn claim(tx: Transaction, minutes: Int, signature: ByteArray) -> Bool {
  spend_with(escrow_datum(), Claim { minutes, signature }, tx)
}

fn refund(tx: Transaction) -> Bool {
  spend_with(escrow_datum(), Refund, tx)
}

// ----- Receipt encoding

// The bytes the off-chain code must reproduce before signing.
test receipt_serialises_to_known_bytes() {
  cbor.serialise(Receipt { escrow_ref, minutes: 90 }) == receipt_90_bytes
}

test receipt_vector_signature_verifies() {
  verify_ed25519_signature(session_vk, receipt_90_bytes, sig_90)
}

// The settings value must be storable in the library's `settings_typed`
// validator, which only admits single-field constructors.
test protocol_settings_are_admissible_in_settings_typed() {
  let value: Data = protocol_settings(fee_bps)
  typed.validate_datum(value)
}

// ----- Claim: must succeed

test claim_partial_usage_splits_between_seller_treasury_and_buyer() {
  claim(claim_90_tx(), 90, sig_90)
}

test claim_full_duration_needs_no_refund_output() {
  // used 18 ADA = 17.1 seller + 0.9 fee, nothing left for the buyer
  let tx = claim_tx(
    locked,
    fee_bps,
    [pay(seller, 17_100_000), pay(treasury, 900_000)],
  )
  claim(tx, 180, sig_180)
}

test claim_with_zero_fee_needs_no_treasury_output() {
  let tx = claim_tx(locked, 0, [pay(seller, 9_000_000), pay(buyer, 9_000_000)])
  claim(tx, 90, sig_90)
}

// The transaction builder tops small outputs up to the minimum ada.
test claim_accepts_topped_up_outputs() {
  let tx = claim_tx(
    locked,
    fee_bps,
    [
      pay(seller, 8_550_000),
      pay(treasury, 1_000_000),
      pay(buyer, 9_000_000),
      pay(submitter, 4_000_000),
    ],
  )
  claim(tx, 90, sig_90)
}

test claim_accepts_validity_ending_just_before_deadline() {
  let tx = Transaction {
    ..claim_90_tx(),
    validity_range: interval.entirely_before(deadline - 1),
  }
  claim(tx, 90, sig_90)
}

// ----- Claim: receipt must fail

// A genuine signature, but for 180 minutes rather than the 90 claimed.
test claim_fails_with_signature_for_other_minutes() {
  !claim(claim_90_tx(), 90, sig_180)
}

test claim_fails_when_signed_with_another_key() {
  !claim(claim_90_tx(), 90, sig_90_other_key)
}

test claim_fails_when_datum_names_another_session_key() {
  let datum = EscrowDatum { ..escrow_datum(), session_vk: other_vk }
  !spend_with(datum, Claim { minutes: 90, signature: sig_90 }, claim_90_tx())
}

// Replay: the receipt was signed for `escrow_ref`, but the escrow being spent
// is a different UTxO with the same datum.
test claim_fails_with_receipt_signed_for_another_escrow() {
  let tx = Transaction {
    ..claim_90_tx(),
    inputs: [escrow_input(other_escrow_ref, locked), wallet_input()],
  }
  !escrow.spend(
    settings_policy,
    Some(escrow_datum()),
    Claim { minutes: 90, signature: sig_90 },
    other_escrow_ref,
    tx,
  )
}

// The builtin halts on a signature that is not 64 bytes.
test claim_fails_with_malformed_signature() fail {
  claim(claim_90_tx(), 90, #"00")
}

// ----- Claim: claim key must fail

/// The correct outputs for 1 of 180 minutes at 5%.
fn outputs_1() -> List<Output> {
  [pay(seller, 95_000), pay(treasury, 5_000), pay(buyer, 17_900_000)]
}

// The same transaction as the attack below, signed by the claim key.
test claim_of_one_minute_succeeds_when_signed_by_claim_key() {
  claim(claim_tx(locked, fee_bps, outputs_1()), 1, sig_1)
}

// The buyer holds the session key, so after a long session they could sign
// themselves a receipt for a single minute and settle before the seller does.
// Every payout is correct for that receipt; only the claim key is missing.
test claim_fails_when_buyer_submits_own_low_receipt() {
  let tx = Transaction {
    ..claim_tx(locked, fee_bps, outputs_1()),
    extra_signatories: [buyer_key],
  }
  !claim(tx, 1, sig_1)
}

test claim_fails_without_claim_key_signature() {
  let tx = Transaction { ..claim_90_tx(), extra_signatories: [] }
  !claim(tx, 90, sig_90)
}

// ----- Claim: minutes must fail

// The receipt for 90 minutes is genuine, but the escrow only allows 89.
test claim_fails_when_minutes_exceed_max_minutes() {
  let datum = EscrowDatum { ..escrow_datum(), max_minutes: 89 }
  !spend_with(datum, Claim { minutes: 90, signature: sig_90 }, claim_90_tx())
}

// The receipt for 0 minutes is genuine and the buyer gets everything back, but
// closing with no usage is `Refund`'s job.
test claim_fails_with_zero_minutes() {
  let tx = claim_tx(locked, fee_bps, [pay(buyer, locked)])
  !claim(tx, 0, sig_0)
}

// ----- Claim: deadline must fail

test claim_fails_after_deadline() {
  let tx = Transaction {
    ..claim_90_tx(),
    validity_range: interval.entirely_before(deadline + 60_000),
  }
  !claim(tx, 90, sig_90)
}

test claim_fails_when_validity_ends_at_deadline() {
  let tx = Transaction {
    ..claim_90_tx(),
    validity_range: interval.entirely_before(deadline),
  }
  !claim(tx, 90, sig_90)
}

test claim_fails_without_validity_upper_bound() {
  let tx = Transaction {
    ..claim_90_tx(),
    validity_range: interval.after(deadline - 600_000),
  }
  !claim(tx, 90, sig_90)
}

// ----- Claim: payouts must fail

test claim_fails_when_seller_is_underpaid() {
  let tx = claim_tx(
    locked,
    fee_bps,
    [pay(seller, 8_549_999), pay(treasury, 450_000), pay(buyer, 9_000_000)],
  )
  !claim(tx, 90, sig_90)
}

test claim_fails_when_treasury_fee_is_underpaid() {
  let tx = claim_tx(
    locked,
    fee_bps,
    [pay(seller, 8_550_000), pay(treasury, 449_999), pay(buyer, 9_000_000)],
  )
  !claim(tx, 90, sig_90)
}

test claim_fails_when_treasury_fee_is_missing() {
  let tx = claim_tx(
    locked,
    fee_bps,
    [pay(seller, 8_550_000), pay(buyer, 9_000_000)],
  )
  !claim(tx, 90, sig_90)
}

test claim_fails_when_buyer_refund_is_underpaid() {
  let tx = claim_tx(
    locked,
    fee_bps,
    [pay(seller, 8_550_000), pay(treasury, 450_000), pay(buyer, 8_999_999)],
  )
  !claim(tx, 90, sig_90)
}

test claim_fails_when_seller_payout_goes_to_another_address() {
  let tx = claim_tx(
    locked,
    fee_bps,
    [pay(submitter, 8_550_000), pay(treasury, 450_000), pay(buyer, 9_000_000)],
  )
  !claim(tx, 90, sig_90)
}

test claim_fails_when_fee_goes_to_another_address() {
  let tx = claim_tx(
    locked,
    fee_bps,
    [pay(seller, 8_550_000), pay(submitter, 450_000), pay(buyer, 9_000_000)],
  )
  !claim(tx, 90, sig_90)
}

test claim_fails_when_refund_goes_to_another_address() {
  let tx = claim_tx(
    locked,
    fee_bps,
    [pay(seller, 8_550_000), pay(treasury, 450_000), pay(submitter, 9_000_000)],
  )
  !claim(tx, 90, sig_90)
}

// Same payment key as the seller, but a different stake part: not the address
// in the datum.
test claim_fails_when_seller_payout_goes_to_another_stake_address() {
  let restaked = seller
    |> address.with_delegation_key(
        #"a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9",
      )
  let tx = claim_tx(
    locked,
    fee_bps,
    [pay(restaked, 8_550_000), pay(treasury, 450_000), pay(buyer, 9_000_000)],
  )
  !claim(tx, 90, sig_90)
}

// The escrow holds less than the 90 minutes cost. Seller and treasury are paid
// in full from the submitter's pocket, yet the claim is refused.
test claim_fails_when_locked_value_does_not_cover_usage() {
  let tx = claim_tx(
    8_999_999,
    fee_bps,
    [pay(seller, 8_550_000), pay(treasury, 450_000)],
  )
  !claim(tx, 90, sig_90)
}

// ----- Claim: settings must fail

// A fee above 100% or below zero. In both transactions every party is paid
// what the arithmetic asks for, so only the range check can refuse them.
test claim_fails_when_fee_bps_is_out_of_range() {
  // 100.01%: fee 9_000_900, seller_amount -900
  let over = claim_tx(
    locked,
    10_001,
    [pay(treasury, 9_000_900), pay(buyer, 9_000_000)],
  )
  // -0.01%: fee -900, seller_amount 9_000_900
  let negative = claim_tx(
    locked,
    -1,
    [pay(seller, 9_000_900), pay(buyer, 9_000_000)],
  )
  !claim(over, 90, sig_90) && !claim(negative, 90, sig_90)
}

test claim_accepts_fee_of_100_percent() {
  let tx = claim_tx(
    locked,
    10_000,
    [pay(treasury, 9_000_000), pay(buyer, 9_000_000)],
  )
  claim(tx, 90, sig_90)
}

test claim_fails_without_settings_reference_input() fail {
  let tx = Transaction { ..claim_90_tx(), reference_inputs: [] }
  claim(tx, 90, sig_90)
}

// Same token name and datum, minted under a policy the attacker controls, and
// a fee of zero.
test claim_fails_with_fake_settings_nft() fail {
  let tx = Transaction {
    ..claim_tx(locked, 0, [pay(seller, 9_000_000), pay(buyer, 9_000_000)]),
    reference_inputs: [
      settings_input(fake_settings_policy, settings_token_name, 0),
    ],
  }
  claim(tx, 90, sig_90)
}

test claim_fails_with_settings_nft_of_another_name() fail {
  let tx = Transaction {
    ..claim_90_tx(),
    reference_inputs: [settings_input(settings_policy, "other", fee_bps)],
  }
  claim(tx, 90, sig_90)
}

// The Settings UTxO must be read, not spent.
test claim_fails_when_settings_utxo_is_a_regular_input() fail {
  let settings = settings_input(settings_policy, settings_token_name, fee_bps)
  let tx = Transaction {
    ..claim_90_tx(),
    inputs: [escrow_input(escrow_ref, locked), wallet_input(), settings],
    reference_inputs: [],
  }
  claim(tx, 90, sig_90)
}

// ----- Double satisfaction must fail

// Two escrows of the same buyer and seller in one transaction, with outputs
// that only satisfy one of them.
test claim_fails_with_two_escrow_inputs() {
  let tx = Transaction {
    ..claim_90_tx(),
    inputs: [
      escrow_input(escrow_ref, locked),
      escrow_input(other_escrow_ref, locked),
      wallet_input(),
    ],
  }
  !claim(tx, 90, sig_90)
}

// The second escrow sits at the same script with a stake key attached.
test claim_fails_with_two_escrow_inputs_at_different_stake_addresses() {
  let second = escrow_input(other_escrow_ref, locked)
  let restaked = Input {
    ..second,
    output: Output {
      ..second.output,
      address: address.from_script(escrow_script_hash)
        |> address.with_delegation_key(
            #"a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9",
          ),
    },
  }
  let tx = Transaction {
    ..claim_90_tx(),
    inputs: [escrow_input(escrow_ref, locked), restaked, wallet_input()],
  }
  !claim(tx, 90, sig_90)
}

test refund_fails_with_two_escrow_inputs() {
  let tx = Transaction {
    ..refund_tx([pay(buyer, locked)]),
    inputs: [
      escrow_input(escrow_ref, locked),
      escrow_input(other_escrow_ref, locked),
      wallet_input(),
    ],
  }
  !refund(tx)
}

// ----- Refund

test refund_after_deadline_returns_everything_to_buyer() {
  refund(refund_tx([pay(buyer, locked)]))
}

// Anyone can submit: no signature and no Settings UTxO are needed.
test refund_accepts_topped_up_output() {
  refund(refund_tx([pay(buyer, locked + 1_000_000), pay(submitter, 3_000_000)]))
}

test refund_fails_before_deadline() {
  let tx = Transaction {
    ..refund_tx([pay(buyer, locked)]),
    validity_range: interval.after(deadline - 1),
  }
  !refund(tx)
}

test refund_fails_when_validity_starts_at_deadline() {
  let tx = Transaction {
    ..refund_tx([pay(buyer, locked)]),
    validity_range: interval.after(deadline),
  }
  !refund(tx)
}

test refund_fails_without_validity_lower_bound() {
  let tx = Transaction {
    ..refund_tx([pay(buyer, locked)]),
    validity_range: interval.entirely_before(deadline + 600_000),
  }
  !refund(tx)
}

test refund_fails_when_buyer_is_underpaid() {
  !refund(refund_tx([pay(buyer, locked - 1)]))
}

test refund_fails_when_paid_to_another_address() {
  !refund(refund_tx([pay(seller, locked)]))
}

// A buyer who also locked a native token gets it back with the ada.
test refund_fails_when_locked_tokens_are_kept() {
  let base = escrow_input(escrow_ref, locked)
  let with_token = Input {
    ..base,
    output: Output {
      ..base.output,
      value: base.output.value |> assets.add(fake_settings_policy, "gem", 1),
    },
  }
  let tx = Transaction {
    ..refund_tx([pay(buyer, locked)]),
    inputs: [with_token, wallet_input()],
  }
  !refund(tx)
}

test spend_fails_without_datum() fail {
  escrow.spend(
    settings_policy,
    None,
    Refund,
    escrow_ref,
    refund_tx([pay(buyer, locked)]),
  )
}

// ----- Properties: payout arithmetic

fn usage_fuzzer() -> Fuzzer<(Int, Int, Int, Int)> {
  fuzz.tuple4(
    // price per minute
    fuzz.int_between(0, 10_000_000),
    // minutes
    fuzz.int_between(1, 10_000),
    // fee, basis points
    fuzz.int_between(0, 10_000),
    // lovelace locked beyond the amount used
    fuzz.int_between(0, 100_000_000),
  )
}

// Every locked lovelace is assigned to exactly one party: nothing is created
// and nothing is left over.
test prop_payouts_conserve_locked_value(
  (price, minutes, bps, surplus) via usage_fuzzer(),
) {
  let locked_lovelace = price * minutes + surplus
  let Payouts { seller_amount, fee, refund } = payouts(
    locked_lovelace,
    price,
    minutes,
    bps,
  )
  and {
    seller_amount + fee + refund == locked_lovelace,
    refund == surplus,
    seller_amount >= 0,
    fee >= 0,
  }
}

// The fee is the basis-point share of the amount used, rounded down, so
// rounding always favours the seller.
test prop_fee_is_rounded_down_share_of_usage(
  (price, minutes, bps, surplus) via usage_fuzzer(),
) {
  let used = price * minutes
  let Payouts { seller_amount, fee, .. } = payouts(
    used + surplus,
    price,
    minutes,
    bps,
  )
  and {
    fee * 10_000 <= used * bps,
    used * bps < ( fee + 1 ) * 10_000,
    seller_amount == used - fee,
  }
}

// ----- Properties: claim transactions

fn claim_fuzzer() -> Fuzzer<(Int, Int, Int)> {
  fuzz.tuple3(
    // price per minute
    fuzz.int_between(1_000, 10_000_000),
    // fee, basis points
    fuzz.int_between(1, 10_000),
    // lovelace locked beyond the amount used
    fuzz.int_between(1, 100_000_000),
  )
}

// For any price, fee rate and locked amount, paying each party exactly its
// share is accepted. The shares are computed here from the formulas in the
// specification, independently of `payouts`.
test prop_claim_accepts_exact_split((price, bps, surplus) via claim_fuzzer()) {
  let used = 90 * price
  let fee = used * bps / 10_000
  let datum = EscrowDatum { ..escrow_datum(), price_per_minute: price }
  let tx = claim_tx(
    used + surplus,
    bps,
    [pay(seller, used - fee), pay(treasury, fee), pay(buyer, surplus)],
  )
  spend_with(datum, Claim { minutes: 90, signature: sig_90 }, tx)
}

// ...and taking any amount away from any one party is rejected.
test prop_claim_rejects_any_shortfall(
  ((price, bps, surplus), victim, shortfall) via fuzz.tuple3(
    claim_fuzzer(),
    fuzz.int_between(0, 2),
    fuzz.int_between(1, 1_000_000),
  ),
) {
  let used = 90 * price
  let fee = used * bps / 10_000
  let cut = fn(party: Int, amount: Int) {
    if party == victim {
      amount - math.min(shortfall, amount)
    } else {
      amount
    }
  }
  let datum = EscrowDatum { ..escrow_datum(), price_per_minute: price }
  let tx = claim_tx(
    used + surplus,
    bps,
    [
      pay(seller, cut(0, used - fee)),
      pay(treasury, cut(1, fee)),
      pay(buyer, cut(2, surplus)),
    ],
  )
  // A fee of 100% leaves the seller nothing that could be taken away.
  or {
    victim == 0 && used == fee,
    !spend_with(datum, Claim { minutes: 90, signature: sig_90 }, tx),
  }
}

// ----- Properties: receipts

fn minutes_other_than_90() -> Fuzzer<Int> {
  fuzz.such_that(fuzz.int_between(1, max_minutes), fn(m) { m != 90 })
}

// A receipt for 90 minutes can't close the session at any other minute count,
// lower or higher, even when every payout matches the claimed count.
test prop_receipt_is_bound_to_its_minutes(minutes via minutes_other_than_90()) {
  let used = minutes * price_per_minute
  let fee = used * fee_bps / 10_000
  let tx = claim_tx(
    locked,
    fee_bps,
    [pay(seller, used - fee), pay(treasury, fee), pay(buyer, locked - used)],
  )
  !claim(tx, minutes, sig_90)
}

// A receipt can't close any escrow UTxO other than the one it names.
test prop_receipt_is_bound_to_its_escrow(
  (transaction_id, output_index) via fuzz.tuple(
    fuzz.bytearray_fixed(32),
    fuzz.int_between(0, 20),
  ),
) {
  let ref = OutputReference { transaction_id, output_index }
  let tx = Transaction {
    ..claim_90_tx(),
    inputs: [escrow_input(ref, locked), wallet_input()],
  }
  or {
    ref == escrow_ref,
    !escrow.spend(
      settings_policy,
      Some(escrow_datum()),
      Claim { minutes: 90, signature: sig_90 },
      ref,
      tx,
    ),
  }
}
