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

/** ADA rounded to `places` decimals, with no zeros at the end: "20", "19.98", "0.333". */
function roundedAda(lovelace: number, places: number): string {
  const fixed = (lovelace / ADA).toFixed(places);
  return fixed.includes(".") ? fixed.replace(/\.?0+$/, "") : fixed;
}

/**
 * A price stored per minute in lovelace, as ADA per hour rounded to two
 * decimals: what a price reads as everywhere ("20" for 333 333 lovelace).
 */
export function adaPerHour(perMinuteLovelace: number): string {
  return roundedAda(perMinuteLovelace * 60, 2);
}

/** The same price per minute, to three decimals at most ("0.333"). */
export function adaPerMinute(perMinuteLovelace: number): string {
  return roundedAda(perMinuteLovelace, 3);
}

/** ADA to two decimals, always both: "0.33", "12.00". For an amount that ticks, such as a running bill. */
export function adaCents(lovelace: number): string {
  return (lovelace / ADA).toFixed(2);
}

/**
 * What a price typed per hour is billed as: the lovelace per minute it is
 * stored as, and the hourly price that comes to when it is not exactly the
 * one typed (20 ADA/h is 333 333 lovelace a minute, which is 19.99998 ADA/h).
 */
export function hourlyBilling(adaPerHourTyped: number): { perMinute: number; effectiveHour?: string } {
  const lovelace = perMinute(adaPerHourTyped);
  const exact = lovelace * 60;
  return Math.abs(exact - adaPerHourTyped * ADA) < 0.5 ? { perMinute: lovelace } : { perMinute: lovelace, effectiveHour: ada(exact) };
}

/** h:mm:ss, or mm:ss under an hour. */
/**
 * The time a session's clock shows: running from the pairing while it is
 * active, stopped at its end afterwards. Once settled it is at most the
 * minutes billed: a session that nobody ended is marked over only when its
 * claim confirms, and that wait was not play.
 */
export function shownTime(
  session: { status: string; pairedAt: number | null; endedAt: number | null; minutes: number; maxMinutes: number },
  now: number,
  minute: number,
): number {
  const { pairedAt } = session;
  if (pairedAt === null) return 0;
  if (session.status === "active") return Math.min(Math.max(0, now - pairedAt), session.maxMinutes * minute);
  const played = Math.max(0, (session.endedAt ?? pairedAt) - pairedAt);
  return session.status === "settled" ? Math.min(played, session.minutes * minute) : played;
}

/**
 * A minute of the day moved between a local clock and UTC. `offset` is what
 * JavaScript's getTimezoneOffset() gives: UTC minus local, in minutes.
 */
export const toUtcMinute = (localMinute: number, offset: number) => (((localMinute + offset) % 1440) + 1440) % 1440;
export const toLocalMinute = (utcMinute: number, offset: number) => toUtcMinute(utcMinute, -offset);

/** "HH:MM" as a minute of the day; undefined for anything else. */
export function minuteOf(time: string): number | undefined {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  return match ? Number(match[1]) * 60 + Number(match[2]) : undefined;
}

/** The lovelace per minute of a price in ADA per hour, to the nearest lovelace. */
export function perMinute(adaPerHour: number): number {
  return Math.round((adaPerHour * ADA) / 60);
}

/** A minute of the day (UTC) as HH:MM. */
export function timeOfDay(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

/** What a listing's status line says: why it cannot be rented, or that it can. */
export function presence(listing: {
  online: boolean;
  open: boolean;
  inUse: boolean;
  paused?: boolean;
  starting?: boolean;
}): string {
  if (!listing.online) return "Offline";
  if (listing.inUse) return "In use";
  if (listing.starting) return "Starting up";
  if (listing.paused) return "Paused";
  return listing.open ? "Online" : "Closed now";
}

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

const DURATION_STEPS = [15, 30, 60, 120, 180, 240, 360, 480, 720, 1440];

/**
 * The durations a buyer can pick for a station, in minutes: the usual steps
 * up to the listing's longest rental, and that longest rental itself.
 */
export function durationChoices(maxMinutes: number): number[] {
  const steps = DURATION_STEPS.filter((minutes) => minutes < maxMinutes);
  return [...steps, maxMinutes];
}

/** An address's page on a public explorer. */
export function explorerAddress(network: string, address: string): string {
  const host = network === "mainnet" ? "cardanoscan.io" : `${network}.cardanoscan.io`;
  return `https://${host}/address/${address}`;
}
