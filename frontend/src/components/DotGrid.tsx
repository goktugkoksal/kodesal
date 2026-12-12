"use client";

import { useEffect, useRef } from "react";

/**
 * A faint grid of dots behind every page, fixed to the window, and on a
 * desktop a second, cyan one that shows only around the pointer. The grid is
 * CSS; this only tells it where the pointer is, once a frame at most, and not
 * at all for touch screens or people who asked for less motion.
 */
export function DotGrid() {
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = grid.current;
    if (!element || !window.matchMedia("(hover: hover) and (prefers-reduced-motion: no-preference)").matches) return;
    let frame = 0;
    let x = 0;
    let y = 0;
    const draw = () => {
      frame = 0;
      element.classList.add("lit");
      element.style.setProperty("--mx", `${x}px`);
      element.style.setProperty("--my", `${y}px`);
    };
    const move = (event: PointerEvent) => {
      x = event.clientX;
      y = event.clientY;
      if (!frame) frame = requestAnimationFrame(draw);
    };
    const leave = () => element.classList.remove("lit");
    window.addEventListener("pointermove", move, { passive: true });
    document.documentElement.addEventListener("pointerleave", leave);
    return () => {
      window.removeEventListener("pointermove", move);
      document.documentElement.removeEventListener("pointerleave", leave);
      cancelAnimationFrame(frame);
    };
  }, []);
  return (
    <div ref={grid} className="dots" aria-hidden="true">
      <i />
    </div>
  );
}
