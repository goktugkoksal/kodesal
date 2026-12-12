"use client";

import { useEffect, useRef } from "react";

import { createHeroScene } from "./scene";

type Props = {
  startedAt: number;
  lively: boolean;
  onReady(): void;
  onError(): void;
};

/**
 * The canvas of the 3D hero. It is loaded on its own (three.js comes with
 * it), and anything that goes wrong in it is reported, not thrown: the hero
 * then keeps its picture.
 */
export default function HeroCanvas({ startedAt, lively, onReady, onError }: Props) {
  const holder = useRef<HTMLDivElement>(null);
  const report = useRef({ onReady, onError });
  report.current = { onReady, onError };

  useEffect(() => {
    const container = holder.current;
    if (!container) return;
    try {
      const scene = createHeroScene(container, {
        startedAt,
        lively,
        onFirstFrame: () => report.current.onReady(),
        onError: (error) => {
          console.warn(error);
          report.current.onError();
        },
      });
      return () => scene.dispose();
    } catch (error) {
      console.warn(error);
      container.replaceChildren();
      report.current.onError();
    }
  }, [startedAt, lively]);

  return <div ref={holder} className="hero-canvas" />;
}
