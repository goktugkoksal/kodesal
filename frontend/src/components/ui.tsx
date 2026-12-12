import type { ReactNode } from "react";

import { presence } from "@/shared/units";

/** The PlayMeter mark: a play triangle made of four meter bars. */
export function Logo() {
  return (
    <svg className="logo" viewBox="14 10 68 80" aria-hidden="true">
      <defs>
        <linearGradient id="playmeter-mark" x1="0" y1="0" x2="1" y2="0" gradientUnits="objectBoundingBox">
          <stop offset="0" stopColor="#00E5FF" />
          <stop offset="0.55" stopColor="#7C4DFF" />
          <stop offset="1" stopColor="#FF2BD6" />
        </linearGradient>
      </defs>
      <g fill="url(#playmeter-mark)">
        <rect x="22" y="14" width="10" height="72" />
        <rect x="36" y="22" width="10" height="56" />
        <rect x="50" y="30" width="10" height="40" />
        <rect x="64" y="38" width="10" height="24" />
      </g>
    </svg>
  );
}

export function Tick() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="#04070A" strokeWidth="3.5" aria-hidden="true">
      <path d="M4 12.5l5 5L20 6.5" strokeLinecap="square" />
    </svg>
  );
}

export function Spinner() {
  return (
    <svg className="spinner" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M12 3a9 9 0 0 1 9 9" stroke="currentColor" strokeWidth="3" />
    </svg>
  );
}

const BADGE_CLASS: Record<string, string> = {
  Online: "online",
  Offline: "offline",
  "In use": "in-use",
  "Closed now": "closed",
  Paused: "closed",
};

/** The class a machine's state is drawn with: online, offline, in-use or closed. */
export const stateClass = (listing: { online: boolean; open: boolean; inUse: boolean; paused?: boolean }) =>
  BADGE_CLASS[presence(listing)];

/** Online, Offline, In use or Closed now, with its dot. */
export function PresenceBadge({ listing }: { listing: { online: boolean; open: boolean; inUse: boolean; paused?: boolean } }) {
  return (
    <span className={`badge ${stateClass(listing)}`}>
      <span className="dot" aria-hidden="true" />
      {presence(listing)}
    </span>
  );
}

type StateProps = {
  /** The small line above the heading: where in a flow this is, or what kind of state. */
  label: string;
  title: string;
  tone?: "slow" | "lost" | "done" | "empty";
  /** Something is in progress: a spinner turns next to the label. */
  busy?: boolean;
  /** A moving bar, for a wait with no known length. */
  bar?: boolean;
  center?: boolean;
  children?: ReactNode;
};

/** A waiting, empty or error state: one label, one heading, what to do next. */
export function StateCard({ label, title, tone, busy, bar, center, children }: StateProps) {
  return (
    <section className={["state", tone, center && "center"].filter(Boolean).join(" ")} role={busy ? "status" : undefined}>
      <p className="label">
        {busy && <Spinner />}
        {label}
      </p>
      <h2>{title}</h2>
      {bar && (
        <div className="bar waiting" aria-hidden="true">
          <span className="chroma" />
        </div>
      )}
      {children}
    </section>
  );
}

/** Contract addresses, keys and transaction hashes: one click away, never on the main surface. */
export function OnChain({ children, title = "On-chain details" }: { children: ReactNode; title?: string }) {
  return (
    <details className="more">
      <summary>{title}</summary>
      {children}
    </details>
  );
}
