/**
 * How every amount of ADA reads on the site. Amounts have two decimals
 * ("16.67 ADA"), prices per minute up to three ("0.333 ADA/min") and prices
 * per hour two, without ".00" when the price is whole ("20 ADA/h").
 *
 * The one place that shows more is "On-chain details", which gives the
 * exact lovelace (`exactAda`, `exactLovelace`), labelled as exact.
 */

const LOVELACE_PER_ADA = 1_000_000;

const amount = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const perMinute = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 3,
  useGrouping: false,
});

/** Never "-0.00". */
const noNegativeZero = (text: string) => (/^-0(\.0+)?$/.test(text) ? text.slice(1) : text);

/** Lovelace as ADA, two decimals, without the unit: "16.67", "1,234.50". */
export function adaNumber(lovelace: number): string {
  return noNegativeZero(amount.format(lovelace / LOVELACE_PER_ADA));
}

/** Lovelace as ADA with the unit: "16.67 ADA". */
export function formatAda(lovelace: number): string {
  return `${adaNumber(lovelace)} ADA`;
}

/** A price per minute (lovelace) as ADA, two to three decimals, without the unit: "0.333". */
export function perMinuteNumber(perMinuteLovelace: number): string {
  return noNegativeZero(perMinute.format(perMinuteLovelace / LOVELACE_PER_ADA));
}

/** A price per minute with the unit: "0.333 ADA/min". */
export function formatAdaPerMin(perMinuteLovelace: number): string {
  return `${perMinuteNumber(perMinuteLovelace)} ADA/min`;
}

/**
 * A price per minute (lovelace) as ADA per hour, without the unit: two
 * decimals, or none when it comes to a whole ADA ("20" for 333 333 lovelace a
 * minute, "19.50"). No thousands separator, so it can stand in a number input.
 */
export function perHourNumber(perMinuteLovelace: number): string {
  const fixed = ((perMinuteLovelace * 60) / LOVELACE_PER_ADA).toFixed(2);
  return noNegativeZero(fixed.endsWith(".00") ? fixed.slice(0, -3) : fixed);
}

/** A price per minute as ADA per hour with the unit: "20 ADA/h". */
export function formatAdaPerHour(perMinuteLovelace: number): string {
  return `${perHourNumber(perMinuteLovelace)} ADA/h`;
}

/** Exact ADA, all six decimals: "19.999980". Only for "On-chain details". */
export function exactAda(lovelace: number): string {
  const sign = lovelace < 0 ? "-" : "";
  const whole = Math.abs(Math.round(lovelace));
  return `${sign}${Math.floor(whole / LOVELACE_PER_ADA)}.${String(whole % LOVELACE_PER_ADA).padStart(6, "0")}`;
}

/** Exact lovelace with grouping: "19,999,980 lovelace". Only for "On-chain details". */
export function exactLovelace(lovelace: number): string {
  return `${Math.round(lovelace).toLocaleString("en-US")} lovelace`;
}
