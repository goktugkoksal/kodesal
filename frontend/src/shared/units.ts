/** One ADA in lovelace. */
export const ADA = 1_000_000;

/**
 * How long a billed minute lasts. 60 s, unless NEXT_PUBLIC_MINUTE_SECONDS
 * shortens it so a demo session produces receipts quickly; the page says so
 * whenever it does.
 */
export function minuteMs(): number {
  const seconds = Number(process.env.NEXT_PUBLIC_MINUTE_SECONDS);
  return Number.isFinite(seconds) && seconds >= 1 && seconds <= 60 ? seconds * 1000 : 60_000;
}

/** Lovelace as ADA: at least two decimals, no trailing zeros beyond them. */
export function ada(lovelace: number): string {
  const fixed = (lovelace / ADA).toFixed(6).replace(/0{1,4}$/, "");
  return fixed;
}

/** h:mm:ss, or mm:ss under an hour. */
export function clock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const two = (n: number) => String(n).padStart(2, "0");
  const hours = Math.floor(total / 3600);
  const rest = `${two(Math.floor((total % 3600) / 60))}:${two(total % 60)}`;
  return hours > 0 ? `${hours}:${rest}` : rest;
}

/** "45 min", "1 h", "1 h 30 min". */
export function duration(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} min`;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

/** The middle of a long identifier cut out. */
export function shorten(text: string, head = 12, tail = 6): string {
  return text.length <= head + tail + 1 ? text : `${text.slice(0, head)}…${text.slice(-tail)}`;
}

/** A transaction's page on a public explorer. */
export function explorerTx(network: string, txHash: string): string {
  const host = network === "mainnet" ? "cardanoscan.io" : `${network}.cardanoscan.io`;
  return `https://${host}/transaction/${txHash}`;
}
