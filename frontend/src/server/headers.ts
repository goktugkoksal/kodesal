// What every answer of the site says about itself, and who may call its API
// from a browser. Used by the middleware; kept apart from it so it is tested.

/**
 * The Content-Security-Policy. Everything the pages load is the site's own:
 * scripts, styles, fonts, the WebAssembly of the Cardano libraries and the
 * receipt worker; the chain is reached through the site's own /api/chain.
 * From elsewhere come only pictures (Steam's game art, a wallet's icon).
 *
 * Links are not a matter of this policy: the stream of a rented machine
 * (https://stream.moonlightweb.top/..., or a seller's own address) opens in a
 * tab of its own. Its origin is still named for frames, next to the wallet
 * extensions', which put their own frames and scripts into the page.
 *
 * Next's pages carry inline scripts, so 'unsafe-inline' stays for scripts;
 * development also needs eval and the reload socket.
 */
export function contentSecurityPolicy(development: boolean): string {
  const extensions = "chrome-extension: moz-extension: safari-web-extension:";
  return [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${development ? " 'unsafe-eval'" : ""} ${extensions}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    `connect-src 'self' data: blob:${development ? " ws: wss:" : ""}`,
    "worker-src 'self' blob:",
    `frame-src 'self' https://stream.moonlightweb.top ${extensions}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(development ? [] : ["upgrade-insecure-requests"]),
  ].join("; ");
}

/** The headers every answer carries. Strict-Transport-Security is the TLS proxy's to add. */
export function securityHeaders(development: boolean): Record<string, string> {
  return {
    "content-security-policy": contentSecurityPolicy(development),
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "strict-origin-when-cross-origin",
    "cross-origin-opener-policy": "same-origin-allow-popups",
    "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=()",
  };
}

/**
 * Whether a browser's request to the API comes from the site's own pages.
 * A browser names the page's origin on every cross-origin request and on
 * every POST; a program that is no browser (a seller's agent) names none.
 */
export function fromOwnPages(origin: string | null, host: string | null): boolean {
  if (origin === null) return true;
  try {
    return host !== null && new URL(origin).host.toLowerCase() === host.toLowerCase();
  } catch {
    // "null", the origin of a sandboxed or local page, among others.
    return false;
  }
}
