"use client";

import { useRouter } from "next/navigation";
import { startTransition, useEffect } from "react";

import { startLiveRefresh } from "@/client/live-refresh";

/**
 * Reads the page's server parts again every 15 seconds while the tab is
 * visible: machine states (Online, In use, Offline, Paused, Starting up), the
 * counts, the lowest price and the footer's figures follow without a reload.
 * The new render replaces the old one in place, so nothing flashes and what
 * the visitor has open or typed stays as it is.
 */
export function LiveRefresh() {
  const router = useRouter();
  useEffect(() => startLiveRefresh(() => startTransition(() => router.refresh())), [router]);
  return null;
}
