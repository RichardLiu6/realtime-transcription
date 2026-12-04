import { NextRequest, NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import { platformUrl, publicOrigin, SSO_CALLBACK_PATH, SSO_STATE_COOKIE, ssoSecret } from "@/lib/larkSso";

// 用 Lark 登录: to the platform, which signs us a one-time ticket (lib/larkSso.ts)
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
  res.headers.set("Cache-Control", "no-store");
  return res;
}
