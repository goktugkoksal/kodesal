"use client";

import { useEffect, useRef } from "react";

import { createHeroScene } from "./scene";

/** The meter in the still: six of twelve segments lit and the seventh half in, about half. */
export const STILL_ELAPSED_MS = 6.5 * 60_000;

declare global {
  interface Window {
    /** The still as a WebP data URL once drawn, or "error: …"; read by scripts/render-hero-still.mjs. */
    __heroStill?: string;
  }
}

/**
 * The 3D case drawn once, as the hero draws it (same camera, colours and
 * framing, no lean toward a pointer), with the meter about half lit, on a
 * transparent background, at the CSS size `width` × `height`. The first frame
 * is kept as WebP. The hero shows that picture where the case is not drawn.
 */
export function HeroStill({ width, height }: { width: number; height: number }) {
  const holder = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = holder.current;
    if (!container) return;
    const scene = createHeroScene(container, {
      startedAt: Date.now() - STILL_ELAPSED_MS,
      lively: false,
      onFirstFrame: () => {
        // Read in the same task as the frame, before the browser presents and clears it.
        const canvas = container.querySelector("canvas");
        window.__heroStill = canvas ? canvas.toDataURL("image/webp", 0.9) : "error: no canvas";
        scene.dispose();
      },
      onError: (error) => {
        window.__heroStill = `error: ${error instanceof Error ? error.message : String(error)}`;
      },
    });
    return () => scene.dispose();
  }, []);
  return <div ref={holder} className="hero-still" style={{ width, height }} />;
}
