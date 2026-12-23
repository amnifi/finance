import { headers } from "next/headers";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { contentSecurityPolicy } from "@/lib/security/csp";
import { policyRedirect, readSiteSettings } from "@/lib/site-settings";

const publicPaths = ["/login", "/signup", "/reset-password"];

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const settings = readSiteSettings(process.env);
  const policy = policyRedirect(pathname, settings);
  if (policy) return NextResponse.redirect(policy);

  const isPublic = publicPaths.includes(pathname);

  const session = await auth.api.getSession({
    headers: await headers(),
  });

  if (!session && !isPublic) {
    return NextResponse.redirect(new URL("/login", request.url));
  }

  // A signed OAuth query on /login is an MCP client asking for a fresh
  // sign-in (prompt=login); the page must render even with a session.
  // The set-password page stays reachable while signed in: the link is for
  // whoever holds it, who may be on a browser another person left signed in.
  if (
    session &&
    isPublic &&
    pathname !== "/reset-password" &&
    !request.nextUrl.searchParams.has("sig")
  ) {
    return NextResponse.redirect(new URL("/app/finance", request.url));
  }

  const response = NextResponse.next();
  const { analytics } = settings;
  if (analytics) {
    response.headers.set(
      "Content-Security-Policy",
      contentSecurityPolicy(analytics.src),
    );
  }
  return response;
}

export const config = {
  matcher: [
    // Excluded: API routes, static assets, image optimization, and the tab
    // and install icons (favicon.ico, icon.svg, .png files), which browsers
    // fetch on the signed-out login page too.
    //
    // Also excluded: the service worker (`serwist/`), the page it precaches for
    // offline use (`~offline`), and the web app manifest, which browsers fetch
    // without cookies. A redirect to /login on any of them breaks the PWA.
    //
    // Also excluded: the root text files crawlers read signed out
    // (robots.txt, humans.txt, llms.txt), and `.well-known/`, the OAuth
    // discovery documents MCP clients fetch before they hold any credential.
    "/((?!api|\\.well-known/|serwist/|~offline|manifest\\.webmanifest|_next/static|_next/image|favicon\\.ico$|icon\\.svg$|.*\\.png$|[^/]+\\.txt$).*)",
  ],
};
