"use client";

import dynamic from "next/dynamic";
import { Component, useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { BillingPill, type Example } from "./BillingPill";
import { randomElapsed } from "./clock";

const HeroCanvas = dynamic(() => import("./HeroCanvas"), { ssr: false });

/** A chunk that does not load, or a render that throws, leaves the picture. */
class Guard extends Component<{ onError(): void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onError();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/**
 * The hero's art: the 3D case, faded in on its first frame, with a small
 * loader in its place until then, and the example's billing pill under it.
 * There is no picture. Where the case is not drawn (a phone, people who asked
 * for less motion, no WebGL 2, any error in the scene) the hero is its text
 * and the pill.
 */
export function Hero3D({ example }: { example: Example | null }) {
  const stage = useRef<HTMLDivElement>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [fits, setFits] = useState(false);
  const [lively, setLively] = useState(false);
  const [inView, setInView] = useState(false);
  const [settled, setSettled] = useState(false);
  const [failed, setFailed] = useState(false);
  const [drawable, setDrawable] = useState(true);
  const [ready, setReady] = useState(false);

  // The example's clock starts on the visitor's side: a random start has no
  // place in the server's HTML.
  useEffect(() => setStartedAt(Date.now() - randomElapsed()), []);

  useEffect(() => {
    const wide = window.matchMedia("(min-width: 768px)");
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
    const hover = window.matchMedia("(hover: hover)");
    const decide = () => {
      const webgl = "WebGL2RenderingContext" in window;
      setDrawable(webgl);
      setFits(wide.matches && !calm.matches && webgl);
      setLively(hover.matches);
    };
    decide();
    const all = [wide, calm, hover];
    for (const query of all) query.addEventListener("change", decide);
    return () => {
      for (const query of all) query.removeEventListener("change", decide);
    };
  }, []);

  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    const watcher = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setInView(true);
        watcher.disconnect();
      }
    });
    watcher.observe(element);
    return () => watcher.disconnect();
  }, []);

  // Not before the page has loaded and the browser has a quiet moment.
  useEffect(() => {
    let idle = 0;
    let timer = 0;
    const go = () => {
      if ("requestIdleCallback" in window) idle = window.requestIdleCallback(() => setSettled(true), { timeout: 2000 });
      else timer = setTimeout(() => setSettled(true), 200) as unknown as number;
    };
    if (document.readyState === "complete") go();
    else window.addEventListener("load", go, { once: true });
    return () => {
      window.removeEventListener("load", go);
      if (idle) window.cancelIdleCallback(idle);
      clearTimeout(timer);
    };
  }, []);

  const show = fits && inView && settled && !failed && startedAt !== null;
  const live = show && ready;
  useEffect(() => {
    if (!show) setReady(false);
  }, [show]);

  const onReady = useCallback(() => setReady(true), []);
  const onError = useCallback(() => setFailed(true), []);

  return (
    <div className="hero-rig">
      <div ref={stage} className={live ? "hero-stage live" : "hero-stage"} aria-hidden="true">
        {/* Until the case is drawn: a small meter filling up, where it will stand. */}
        {!failed && drawable && (
          <div className="hero-loader">
            <i />
            <span>Loading</span>
          </div>
        )}
        {show && (
          <Guard onError={onError}>
            <HeroCanvas startedAt={startedAt} lively={lively} onReady={onReady} onError={onError} />
          </Guard>
        )}
      </div>
      {example && <BillingPill example={example} startedAt={startedAt} />}
    </div>
  );
}
