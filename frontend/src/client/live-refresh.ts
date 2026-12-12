/** How often a page with machine states on it reads them again. */
export const LIVE_REFRESH_MS = 15_000;

type Visibility = {
  readonly visibilityState: DocumentVisibilityState;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
};

/**
 * Call `refresh` every `every` ms while the page is visible. A hidden tab
 * asks nothing; when it is shown again it refreshes at once if a refresh was
 * due meanwhile, then keeps the rhythm. Returns a function that stops it all.
 */
export function startLiveRefresh(
  refresh: () => void,
  options: { every?: number; doc?: Visibility; now?: () => number } = {},
): () => void {
  const every = options.every ?? LIVE_REFRESH_MS;
  const doc = options.doc ?? document;
  const now = options.now ?? Date.now;
  let last = now();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const schedule = (delay: number) => {
    clearTimeout(timer);
    timer = setTimeout(tick, delay);
  };
  const tick = () => {
    timer = undefined;
    if (doc.visibilityState !== "visible") return;
    last = now();
    refresh();
    schedule(every);
  };
  const onVisibility = () => {
    if (doc.visibilityState !== "visible") {
      clearTimeout(timer);
      timer = undefined;
      return;
    }
    schedule(Math.max(0, every - (now() - last)));
  };

  doc.addEventListener("visibilitychange", onVisibility);
  if (doc.visibilityState === "visible") schedule(every);
  return () => {
    clearTimeout(timer);
    doc.removeEventListener("visibilitychange", onVisibility);
  };
}
