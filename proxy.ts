import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

// Optimistic check only: no session cookie → go to /login. The real check (database lookup, role) happens in
// each page via requirePage() and in each API route via authorize(), so a forged cookie gets nothing.
const PUBLIC = ["/login", "/signup", "/forgot-password", "/reset-password"];

export function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  if (PUBLIC.some((p) => pathname === p)) return NextResponse.next();
  if (!req.cookies.has("sa_session")) {
    const url = new URL("/login", req.url);
    if (pathname !== "/") url.searchParams.set("next", pathname + search);
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

// Pages only: API routes answer 401 themselves (and the CV service posts to /api without a browser session).
export const config = { matcher: ["/((?!api/|_next/|favicon.ico|.*\\..*).*)"] };
