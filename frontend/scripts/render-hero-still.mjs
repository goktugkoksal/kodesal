// Draws the hero's 3D case once and saves it as the picture the hero shows
// where the case is not drawn: public/hero-case.webp (desktop) and
// public/hero-case-phone.webp (phones). Same scene, camera and colours as the
// live hero, the meter about half lit, transparent around the case.
//
//   1. start the dev server:     npm run dev            (or just frontend)
//   2. in another terminal:      npm run render:hero
//
// Options, as environment variables:
//   BASE=http://localhost:3000   where the dev server answers
//   CHROME=/path/to/chrome       a Chrome or Chromium to draw with; without it,
//                                the installed Google Chrome is used
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright-core";

const base = process.env.BASE ?? "http://localhost:3000";
const out = (name) => fileURLToPath(new URL(`../public/${name}`, import.meta.url));

// The hero's stage at 1920 px wide (736 × 692) and on a 390 px phone (358 × 278),
// drawn at twice the pixels for sharp screens.
const stills = [
  { file: "hero-case.webp", width: 736, height: 692 },
  { file: "hero-case-phone.webp", width: 358, height: 278 },
];

const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" });
try {
  for (const { file, width, height } of stills) {
    const context = await browser.newContext({ viewport: { width: width + 40, height: height + 40 }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    await page.goto(`${base}/hero-still?w=${width}&h=${height}`, { waitUntil: "load" });
    const handle = await page.waitForFunction(() => window.__heroStill, undefined, { timeout: 60_000 });
    const still = await handle.jsonValue();
    if (!still.startsWith("data:image/webp;base64,")) throw new Error(`${file}: ${still.slice(0, 200)}`);
    const bytes = Buffer.from(still.slice(still.indexOf(",") + 1), "base64");
    await writeFile(out(file), bytes);
    console.log(`${file}: ${width * 2} × ${height * 2}, ${Math.round(bytes.length / 1024)} KB`);
    await context.close();
  }
} finally {
  await browser.close();
}
