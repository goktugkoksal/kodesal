import { ApiError } from "./errors";
import { callerOf, RateLimiter, type Limits } from "./ratelimit";

// Some requests besides the chain proxy make this backend ask the chain with
// its one provider key: registering a session, listing a wallet's escrows,
// looking for a settlement. They are counted per caller as the proxy's are,
// in a budget of their own, so that nobody spends the key through them.

/** A page looks for its settlement every few seconds; an agent registers a lock now and then. */
export const LOOKUP_LIMITS: Limits = {
  caller: { burst: 60, perSecond: 2 },
  everyone: { burst: 300, perSecond: 10 },
};

const holder = globalThis as { __cafeLookupLimiter?: RateLimiter };

/** Count one chain lookup made for `request`; false when its caller has to wait. */
export function lookupAllowed(request: Request, now = Date.now()): boolean {
  return (holder.__cafeLookupLimiter ??= new RateLimiter(LOOKUP_LIMITS)).take(callerOf(request), now).ok;
}

/** Count one chain lookup made for `request`, or refuse the request with 429. */
export function requireLookup(request: Request, now = Date.now()): void {
  const verdict = (holder.__cafeLookupLimiter ??= new RateLimiter(LOOKUP_LIMITS)).take(callerOf(request), now);
  if (!verdict.ok) {
    throw new ApiError(429, "Too many requests from this address; slow down", verdict.retryAfterSeconds);
  }
}
