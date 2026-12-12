"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Anchors the home page had while it was the marketplace, and where they lead now. */
const MOVED: Record<string, string> = { "#listings": "/marketplace", "#machines": "/marketplace" };

/** Sends a link to an anchor that has left this page on to its new place. */
export function OldAnchors() {
  const router = useRouter();
  useEffect(() => {
    const target = MOVED[window.location.hash];
    if (target !== undefined) router.replace(target);
  }, [router]);
  return null;
}
