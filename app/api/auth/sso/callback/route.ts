import { NextRequest, NextResponse } from "next/server";
import { signToken } from "@/lib/auth";
import { getUserByEmail } from "@/lib/edge-config";
import { claimTicket, LARK_SESSION_DAYS, publicOrigin, recordLarkLogin, SSO_STATE_COOKIE, ssoSecret, verifyTicket } from "@/lib/larkSso";

// Back from the platform with a ticket: check it, then sign in by email
export async function GET(req: NextRequest) {
  // The host the browser used (the login cookie must land on it)
  const origin = publicOrigin(req);
  const fail = (code: string) => {
    const res = NextResponse.redirect(new URL(`/login?sso=${code}`, origin));
    res.cookies.set(SSO_STATE_COOKIE, "", { path: "/api/auth/sso", maxAge: 0 });
    return res;
  };
  const secret = ssoSecret();
  if (!secret) return fail("unavailable");
  const ticket = req.nextUrl.searchParams.get("ticket") ?? "";
  const state = req.nextUrl.searchParams.get("state") ?? "";
  const expected = req.cookies.get(SSO_STATE_COOKIE)?.value;
  if (!ticket || !state || !expected || state !== expected) return fail("expired");
  const t = await verifyTicket(ticket, state, secret);
  if (!t) return fail("invalid");
  if (!(await claimTicket(t.jti))) return fail("expired");

  await recordLarkLogin(t).catch((error) => console.error("[sso] record login failed:", error));
  // A name given in this site's admin page wins over Lark's
  const listed = await getUserByEmail(t.email).catch(() => null);
  const name = listed?.name || t.name;
  const authToken = await signToken({ email: t.email, name, via: "lark" }, `${LARK_SESSION_DAYS}d`);
  console.log(`[sso] lark login ${t.email.split("@")[1]}`);

  const res = NextResponse.redirect(new URL("/", origin), 303);
  res.cookies.set("auth_token", authToken, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 60 * 60 * 24 * LARK_SESSION_DAYS,
    path: "/",
  });
  res.cookies.set(SSO_STATE_COOKIE, "", { path: "/api/auth/sso", maxAge: 0 });
  res.headers.set("Cache-Control", "no-store");
  res.headers.set("Referrer-Policy", "no-referrer");
  return res;
}
