import { NextRequest, NextResponse } from "next/server";
import { jwtVerify } from "jose";

function getSecret() {
  return new TextEncoder().encode(process.env.JWT_SECRET || "");
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Public routes — no auth needed
  if (
    pathname === "/login" ||
    // Must be public: without it the admin login page fell through to the
    // auth_token check below and bounced to /login
    pathname === "/admin/login" ||
    pathname.startsWith("/api/auth/") ||
    pathname === "/api/admin/auth" ||
    // Model evaluation: the route itself 404s outside preview deployments,
    // which are behind Vercel Authentication
    pathname === "/api/eval" ||
    // Shared live captions: the viewer page and its polling are for people
    // without an account (the unguessable room id is the access); the
    // host's publish / stop (POST, DELETE) still need a login
    pathname.startsWith("/live/") ||
    (pathname.startsWith("/api/live/") && request.method === "GET") ||
    // Vercel Cron: the route checks CRON_SECRET itself
    pathname.startsWith("/api/cron/") ||
    // API for scripts / the CLI: a personal token (Authorization: Bearer
    // abl_…), checked by the routes themselves (lib/apiAuth.ts)
    pathname.startsWith("/api/v1/") ||
    // The ABL platform reading usage (HMAC token checked by the route)
    pathname === "/api/platform/usage" ||
    // The CLI itself (public/abl.mjs, no secrets), fetched with curl
    pathname === "/abl.mjs" ||
    // How AI agents use that API (lib/agentGuide.ts), no token in it
    pathname === "/llms.txt" ||
    // Connection check: for people who can't sign in (no code arrives)
    // too. Signed out it skips what needs a login (app/diagnose/page.tsx);
    // /api/feedback checks the sender itself (anonymous: topic diagnose,
    // per IP)
    pathname === "/diagnose" ||
    pathname === "/api/ping" ||
    pathname === "/api/feedback" ||
    pathname === "/favicon.ico" ||
    // Installable app: the browser fetches these without cookies
    pathname === "/manifest.webmanifest" ||
    pathname === "/sw.js" ||
    pathname === "/apple-touch-icon.png" ||
    pathname.startsWith("/icons/")
  ) {
    return NextResponse.next();
  }

  // Admin API routes — check admin_token
  if (pathname.startsWith("/api/admin/")) {
    const adminToken = request.cookies.get("admin_token")?.value;
    if (!adminToken) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    try {
      const { payload } = await jwtVerify(adminToken, getSecret());
      if (!payload.isAdmin) throw new Error("Not admin");
      return NextResponse.next();
    } catch {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
  }

  // Admin pages — check admin_token, redirect to /admin/login
  if (pathname.startsWith("/admin") && pathname !== "/admin/login") {
    const adminToken = request.cookies.get("admin_token")?.value;
    if (!adminToken) {
      return NextResponse.redirect(new URL("/admin/login", request.url));
    }
    try {
      const { payload } = await jwtVerify(adminToken, getSecret());
      if (!payload.isAdmin) throw new Error("Not admin");
      return NextResponse.next();
    } catch {
      return NextResponse.redirect(new URL("/admin/login", request.url));
    }
  }

  // All other routes — check auth_token
  const token = request.cookies.get("auth_token")?.value;
  if (!token) {
    return NextResponse.redirect(new URL("/login", request.url));
  }

  try {
    await jwtVerify(token, getSecret());
    return NextResponse.next();
  } catch {
    // Token expired or invalid
    const response = NextResponse.redirect(new URL("/login", request.url));
    response.cookies.delete("auth_token");
    return response;
  }
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
