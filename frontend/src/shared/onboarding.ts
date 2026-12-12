/** The seller page's steps, in order: connect the wallet, sign price and hours, fund the agent. */
export const ONBOARDING_STEPS = ["Connect wallet", "Price & hours", "Fund the agent"] as const;

export type StepState = "done" | "current" | "locked";

/**
 * Where a seller is on their machine's page, read only from what is stored
 * (the listing's seller, the agent's balance) and the wallet connected now,
 * so that a reload lands on the same step.
 *
 * - Connect wallet: done once a wallet is connected, and for a machine that
 *   already has a seller, as long as no other wallet is connected (whoever
 *   signed it connected theirs; another wallet must not look like it).
 * - Price & hours: done once a seller has signed the terms.
 * - Fund the agent: done once the agent holds enough to settle a session.
 *
 * `current` is the first step not done, or 4 when all are.
 */
export function onboardingSteps(state: {
  /** The listing's seller (payout address); null before the first signature. */
  seller: string | null;
  /** The wallet connected in this browser. */
  address: string | undefined;
  /** The agent holds enough to claim. */
  funded: boolean;
}): { done: [boolean, boolean, boolean]; current: 1 | 2 | 3 | 4; otherWallet: boolean } {
  const bound = state.seller !== null;
  const otherWallet = bound && state.address !== undefined && state.address !== state.seller;
  const done: [boolean, boolean, boolean] = [
    bound ? !otherWallet : state.address !== undefined,
    bound,
    state.funded,
  ];
  const first = done.findIndex((step) => !step);
  return { done, current: first === -1 ? 4 : ((first + 1) as 1 | 2 | 3), otherWallet };
}

/**
 * How a step is drawn: done and current as they are, every later step locked
 * until the ones before it are done. A done step the seller reopened is the
 * open one; otherwise the current step is.
 */
export function stepStates(done: readonly boolean[], current: number): StepState[] {
  return done.map((isDone, index) => (isDone ? "done" : index + 1 === current ? "current" : "locked"));
}

/** Which step's body is open: the one reopened, if it is done or current, else the current one. */
export function openStep(current: number, reopened: number | undefined, states: readonly StepState[]): number {
  if (reopened !== undefined && states[reopened - 1] !== undefined && states[reopened - 1] !== "locked") return reopened;
  return current;
}
