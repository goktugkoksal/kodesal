import { NextResponse, type NextRequest } from "next/server";

import { fromOwnPages, securityHeaders } from "@/server/headers";

// Runs before every page and API route. The API is for the site's own pages
// and for sellers' agents: a browser on another origin is refused, and no
// answer ever carries a CORS header that would let one read it. Every answer
// gets the security headers.

const HEADERS = Object.entries(securityHeaders(process.env.NODE_ENV !== "production"));

function withHeaders(response: NextResponse): NextResponse {
  for (const [name, value] of HEADERS) response.headers.set(name, value);
  return response;
}

export function middleware(request: NextRequest) {
  if (request.nextUrl.pathname.startsWith("/api/")) {
    if (!fromOwnPages(request.headers.get("origin"), request.headers.get("host"))) {
      return withHeaders(NextResponse.json({ error: "This API serves its own site only" }, { status: 403 }));
    }
    // A preflight is only ever sent from another origin, or for what the pages never do.
    if (request.method === "OPTIONS") return withHeaders(new NextResponse(null, { status: 204 }));
  }
  return withHeaders(NextResponse.next());
}

export const config = {
  // Not the build's own static files, which carry nothing to protect.
  matcher: ["/((?!_next/static|_next/image).*)"],
};
