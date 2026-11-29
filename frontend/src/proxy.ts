// Next 16 `proxy` (the renamed middleware). Every first page visit without a session cookie gets
// its own private guest account, so people can chat without signing up. Nothing is blocked: if the
// backend is down the page still renders and the API calls show the usual errors.
import { NextResponse, type NextRequest } from "next/server";

import { SESSION_COOKIE, clientAddressHeaders, mintGuest, sessionCookieOptions } from "@/lib/server/backend";

export async function proxy(request: NextRequest) {
  if (process.env.NEXT_PUBLIC_USE_MOCKS === "1" || request.cookies.has(SESSION_COOKIE)) {
    return NextResponse.next();
  }
  // Only real page navigations: skip prefetches and other non-document requests.
  const purpose = request.headers.get("next-router-prefetch") ?? request.headers.get("purpose");
  if (request.method !== "GET" || purpose) return NextResponse.next();

  const guest = await mintGuest(undefined, clientAddressHeaders(request));
  if (!guest) return NextResponse.next();

  // Make the cookie visible to this very request (server components read it via cookies()) ...
  request.cookies.set(SESSION_COOKIE, guest.token);
  const response = NextResponse.next({ request: { headers: new Headers(request.headers) } });
  // ... and persist it in the browser.
  response.cookies.set(SESSION_COOKIE, guest.token, sessionCookieOptions(guest.expiresIn));
  return response;
}

export const config = {
  // Not /api (the BFF mints its own), /_next, static files (anything with a dot), /login, /signup.
  matcher: ["/((?!api|_next|login|signup|.*\..*).*)"],
};
