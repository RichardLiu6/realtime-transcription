import { NextRequest, NextResponse } from "next/server";
import { verifyToken } from "@/lib/auth";
import { AccountError, larkSignIn, linkLogin, pendingMerge, sessionAccountId, setSession } from "@/lib/accounts";
import { challengeOf, publicOrigin, takeHandoff } from "@/lib/larkSso";

// The mobile app, back from Lark in the system sign-in browser: trade the
// one-time code (and the secret whose hash started it) for the login cookie
// in the app's own web view — or, started from the account page, add Lark to
// the account signed in here. Answers where the page goes next.
export async function POST(req: NextRequest) {
  // Only this site's own page (the app's web view) may trade a code: it sets
  // a login cookie, or links a Lark login to the account signed in here
  const origin = req.headers.get("origin");
  const fetchSite = req.headers.get("sec-fetch-site");
  if (
    !req.headers.get("content-type")?.toLowerCase().startsWith("application/json") ||
    (origin && origin !== publicOrigin(req)) ||
    (fetchSite && fetchSite !== "same-origin")
  ) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  const body = (await req.json().catch(() => null)) as { code?: unknown; verifier?: unknown } | null;
  const code = typeof body?.code === "string" ? body.code : "";
  const verifier = typeof body?.verifier === "string" ? body.verifier : "";
  const json = (redirect: string, status = 200) =>
    NextResponse.json({ redirect }, { status, headers: { "Cache-Control": "no-store" } });
  if (!/^[A-Za-z0-9_-]{43}$/.test(code) || verifier.length < 43 || verifier.length > 128) {
    return json("/login?sso=invalid", 400);
  }

  let h;
  try {
    h = await takeHandoff(code);
  } catch (error) {
    console.error("[sso] handoff read failed:", error);
    return json("/login?sso=unavailable", 503);
  }
  // Unknown, used or older than 2 minutes
  if (!h) return json("/login?sso=expired", 400);
  const fail = (c: string, status = 400) => json(h.link ? `/settings/account?error=${c}` : `/login?sso=${c}`, status);
  if ((await challengeOf(verifier)) !== h.challenge) return fail("invalid");

  if (h.link) {
    const session = await verifyToken(req.cookies.get("auth_token")?.value ?? "");
    const id = sessionAccountId(session);
    if (!id || session?.role === "guest" || id === "guest" || id === "admin") return fail("signed_out");
    try {
      const { merged, pendingFrom } = await linkLogin(id, "lark", h.unionId);
      // Another account has this Lark: the account page asks first
      if (pendingFrom) return json(`/settings/account?merge=${await pendingMerge(id, "lark", h.unionId)}`);
      console.log(`[sso] lark linked in the app${merged ? " (merged an account)" : ""}`);
      return json(`/settings/account?linked=lark${merged ? "&merged=1" : ""}`);
    } catch (error) {
      if (error instanceof AccountError) return fail(error.code);
      console.error("[sso] link failed:", error);
      return fail("unavailable", 503);
    }
  }

  try {
    const account = await larkSignIn(h);
    console.log(`[sso] lark login in the app${h.email ? ` ${h.email.split("@")[1]}` : " (no email)"}`);
    const res = json("/");
    await setSession(res, account, "lark");
    return res;
  } catch (error) {
    console.error("[sso] sign-in failed:", error);
    return fail("unavailable", 503);
  }
}
