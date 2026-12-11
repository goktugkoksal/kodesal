// A limit on how often the chain proxy may be called. Everyone reaches the
// chain through this backend's one provider key (buyers' pages, sellers'
// agents), and the provider slows down or cuts off a key that is used too
// hard. So each caller gets a bucket of its own, and all callers together
// share a second one, which also holds when one caller comes under many names.

export type Bucket = { burst: number; perSecond: number };
export type Limits = { caller: Bucket; everyone: Bucket };

/**
 * What the proxy allows. An agent asks a handful of times every 15 seconds; a
 * page that builds a transaction asks a few dozen times at once.
 */
export const CHAIN_LIMITS: Limits = {
  caller: { burst: 90, perSecond: 3 },
  everyone: { burst: 600, perSecond: 20 },
};

type Level = { tokens: number; at: number };

export type Verdict = { ok: true } | { ok: false; retryAfterSeconds: number };

export class RateLimiter {
  private readonly callers = new Map<string, Level>();
  private everyone: Level | undefined;
  private swept = 0;

  constructor(private readonly limits: Limits = CHAIN_LIMITS) {}

  /** How many callers are remembered. */
  get size(): number {
    return this.callers.size;
  }

  /** Count one request of `caller` at time `now` (ms), or refuse it. */
  take(caller: string, now: number): Verdict {
    const { limits } = this;
    const mine = refill(this.callers.get(caller), limits.caller, now);
    const all = refill(this.everyone, limits.everyone, now);
    this.sweep(now);
    const short = [
      { level: mine, bucket: limits.caller },
      { level: all, bucket: limits.everyone },
    ].filter(({ level }) => level.tokens < 1);
    if (short.length > 0) {
      // Nothing is taken from either bucket for a request that is refused.
      if (this.callers.has(caller)) this.callers.set(caller, mine);
      this.everyone = all;
      const wait = Math.max(...short.map(({ level, bucket }) => (1 - level.tokens) / bucket.perSecond));
      return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil(wait)) };
    }
    this.callers.set(caller, { tokens: mine.tokens - 1, at: now });
    this.everyone = { tokens: all.tokens - 1, at: now };
    return { ok: true };
  }

  /** Drop callers whose bucket has filled up again: they are as good as new. */
  private sweep(now: number): void {
    if (now - this.swept < 10_000) return;
    this.swept = now;
    const { burst, perSecond } = this.limits.caller;
    for (const [caller, level] of this.callers) {
      if (level.tokens + ((now - level.at) / 1000) * perSecond >= burst) this.callers.delete(caller);
    }
  }
}

function refill(level: Level | undefined, bucket: Bucket, now: number): Level {
  if (level === undefined) return { tokens: bucket.burst, at: now };
  const gained = (Math.max(0, now - level.at) / 1000) * bucket.perSecond;
  return { tokens: Math.min(bucket.burst, level.tokens + gained), at: now };
}

/**
 * Who a request is from: the address the server saw, which Next puts into
 * x-forwarded-for. A caller that connects directly can write that header
 * itself and so pick its own name; the shared bucket is what bounds that.
 */
export function callerOf(request: Request): string {
  const hops = (request.headers.get("x-forwarded-for") ?? "").split(",").map((hop) => hop.trim());
  return hops.filter((hop) => hop !== "").at(-1)?.slice(0, 64) ?? "unknown";
}
