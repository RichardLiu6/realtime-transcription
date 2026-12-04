import { NextRequest, NextResponse } from "next/server";
import { verifyToken } from "@/lib/auth";
import { AccountError, larkSignIn, linkLogin, sessionAccountId, setSession } from "@/lib/accounts";
import { claimTicket, publicOrigin, SSO_LINK_COOKIE, SSO_STATE_COOKIE, ssoSecret, verifyTicket } from "@/lib/larkSso";

// Back from the platform with a ticket: check it, then sign in to the account
// with this Lark id (the platform's user id) — or, coming from the account
// page (/start?link=1), add Lark to the signed-in account
export async function GET(req: NextRequest) {
  // The host the browser used (the login cookie must land on it)
  const origin = publicOrigin(req);
  const clear = (res: NextResponse) => {
    res.cookies.set(SSO_STATE_COOKIE, "", { path: "/api/auth/sso", maxAge: 0 });
    res.cookies.set(SSO_LINK_COOKIE, "", { path: "/api/auth/sso", maxAge: 0 });
    res.headers.set("Cache-Control", "no-store");
    res.headers.set("Referrer-Policy", "no-referrer");
    return res;
  };
  const linking = req.cookies.get(SSO_LINK_COOKIE)?.value === "1";
  const fail = (code: string) =>
    clear(NextResponse.redirect(new URL(linking ? `/settings/account?error=${code}` : `/login?sso=${code}`, origin)));
  const secret = ssoSecret();
  if (!secret) return fail("unavailable");
  const ticket = req.nextUrl.searchParams.get("ticket") ?? "";
  const state = req.nextUrl.searchParams.get("state") ?? "";
  const expected = req.cookies.get(SSO_STATE_COOKIE)?.value;
  if (!ticket || !state || !expected || state !== expected) return fail("expired");
  const t = await verifyTicket(ticket, state, secret);
  if (!t) return fail("invalid");
  if (!(await claimTicket(t.jti))) return fail("expired");

  if (linking) {
    const session = await verifyToken(req.cookies.get("auth_token")?.value ?? "");
    const id = sessionAccountId(session);
    if (!id || session?.role === "guest" || id === "guest" || id === "admin") return fail("signed_out");
    try {
      const { merged } = await linkLogin(id, "lark", t.unionId);
      console.log(`[sso] lark linked${merged ? " (merged an account)" : ""}`);
      return clear(NextResponse.redirect(new URL(`/settings/account?linked=lark${merged ? "&merged=1" : ""}`, origin), 303));
    } catch (error) {
      if (error instanceof AccountError) return fail(error.code);
      console.error("[sso] link failed:", error);
      return fail("unavailable");
    }
  }

  try {
    const account = await larkSignIn(t);
    console.log(`[sso] lark login${t.email ? ` ${t.email.split("@")[1]}` : " (no email)"}`);
    const res = NextResponse.redirect(new URL("/", origin), 303);
    await setSession(res, account, "lark");
    return clear(res);
  } catch (error) {
    console.error("[sso] sign-in failed:", error);
    return fail("unavailable");
  }
}
