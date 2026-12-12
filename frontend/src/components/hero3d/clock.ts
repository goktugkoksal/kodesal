/**
 * The example session's clock. The meter on the 3D case and the billing pill
 * under it both read it, from the same starting moment, so they stay in step.
 * It is an illustration, never a real session.
 */

export const METER_SEGMENTS = 12;
const MINUTE = 60_000;

/** A starting point 1 to 9 minutes in, so that the example is under way. */
export function randomElapsed(random: () => number = Math.random): number {
  const minutes = 1 + Math.floor(random() * 9);
  const seconds = Math.floor(random() * 60);
  return Math.min(minutes, 9) * MINUTE + seconds * 1000;
}

/**
 * The meter: one segment per whole minute played, the next one fading in over
 * the running minute; after the twelfth it starts over.
 */
export function meterAt(elapsedMs: number): { lit: number; fade: number } {
  const elapsed = Math.max(0, elapsedMs);
  return {
    lit: Math.floor(elapsed / MINUTE) % METER_SEGMENTS,
    fade: (elapsed % MINUTE) / MINUTE,
  };
}

/** How bright a segment is, 0 to 1, counted from the bottom. */
export function segmentLevel(index: number, elapsedMs: number): number {
  const { lit, fade } = meterAt(elapsedMs);
  if (index < lit) return 1;
  return index === lit ? fade : 0;
}

/**
 * The pill: the time ticks every second; what is billed steps once a minute,
 * the price times the whole minutes played, as the contract bills.
 */
export function billingAt(elapsedMs: number, pricePerMinute: number): { time: string; billedLovelace: number } {
  const seconds = Math.floor(Math.max(0, elapsedMs) / 1000);
  const minutes = Math.floor(seconds / 60);
  const two = (value: number) => String(value).padStart(2, "0");
  return { time: `${two(minutes)}:${two(seconds % 60)}`, billedLovelace: minutes * pricePerMinute };
}
