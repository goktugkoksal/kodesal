"use client";

import Link from "next/link";

import { useWallet } from "@/client/wallet";
import { ownsListing } from "@/shared/identity";

/**
 * What a machine's card offers whoever is looking: "Rent & play" while it
 * can be rented, the reason while it cannot, and for the wallet it pays,
 * "Your machine" with the way to manage it. Nobody rents their own machine.
 */
export function RentAction({
  listing,
  state,
  glow,
}: {
  listing: { id: string; sellerKey: string | null };
  /** Online, Offline, In use, Starting up, Paused or Closed now. */
  state: string;
  glow?: boolean;
}) {
  const { keyHash } = useWallet();
  if (ownsListing(keyHash, listing)) {
    return (
      <span className="own-machine">
        <span className="tag seller">Your machine</span>
        <Link className="btn pink" href="/machines/mine">
          Manage
        </Link>
      </span>
    );
  }
  if (state !== "Online") {
    return (
      <button type="button" className="btn" disabled>
        {state === "Offline" ? "Unavailable" : state}
      </button>
    );
  }
  const rent = (
    <Link className="btn primary" href={`/listings/${listing.id}`}>
      Rent &amp; play
    </Link>
  );
  return glow ? <span className="glow">{rent}</span> : rent;
}
