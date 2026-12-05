import { NextRequest, NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import { platformUrl, publicOrigin, SSO_APP_COOKIE, SSO_CALLBACK_PATH, SSO_LINK_COOKIE, SSO_STATE_COOKIE, ssoSecret, validChallenge } from "@/lib/larkSso";

// 用 Lark 登录: to the platform, which signs us a one-time ticket (lib/larkSso.ts).
// ?link=1 (the account page): add Lark to the signed-in account instead.
// ?app=<challenge> (the mobile app, in the system sign-in browser): the
// callback hands the result to the app with a one-time code (lib/larkSso.ts).
export async function GET(req: NextRequest) {
  if (!ssoSecret()) return NextResponse.redirect(new URL("/login?sso=unavailable", publicOrigin(req)));
  const state = randomBytes(24).toString("base64url");
  const target = new URL(`${platformUrl()}/api/sso/translate`);
  target.searchParams.set("return", `${publicOrigin(req)}${SSO_CALLBACK_PATH}`);
  target.searchParams.set("state", state);
  const res = NextResponse.redirect(target);
  res.cookies.set(SSO_STATE_COOKIE, state, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 600,
    path: "/api/auth/sso",
  });
  const cookie = { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax" as const, maxAge: 600, path: "/api/auth/sso" };
  if (req.nextUrl.searchParams.get("link") === "1") res.cookies.set(SSO_LINK_COOKIE, "1", cookie);
  else res.cookies.set(SSO_LINK_COOKIE, "", { ...cookie, maxAge: 0 });
  const challenge = req.nextUrl.searchParams.get("app");
  if (validChallenge(challenge)) res.cookies.set(SSO_APP_COOKIE, challenge, cookie);
  else res.cookies.set(SSO_APP_COOKIE, "", { ...cookie, maxAge: 0 });
  res.headers.set("Cache-Control", "no-store");
  return res;
}
