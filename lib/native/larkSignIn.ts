// 用 Lark 登录 in the mobile app (owner's call 2026-12-04): Lark's pages open
// in the system's sign-in browser (native plugin "AppSignIn": iOS
// ASWebAuthenticationSession, Android the browser + an abltranslate:// link
// back), not in the app's web view — there Lark's "open in the Lark app"
// leads nowhere and the platform's page sat under the status bar. The
// callback hands back a one-time code; this page trades it, with the secret
// whose hash started the sign-in, at /api/auth/sso/handoff (lib/larkSso.ts).
//
// Apps built before the plugin keep the old way (the page navigates itself).

interface AppSignInPlugin {
  // Opens `url`; resolves with the abltranslate://… address it came back to.
  // Rejects when the user closed the browser ("cancelled") or it failed.
  signIn(options: { url: string; scheme: string }): Promise<{ url: string }>;
}

function plugin(): AppSignInPlugin | null {
  if (typeof window === "undefined") return null;
  const cap = (
    window as unknown as {
      Capacitor?: { isNativePlatform?: () => boolean; Plugins?: { AppSignIn?: AppSignInPlugin } };
    }
  ).Capacitor;
  if (!cap?.isNativePlatform?.()) return null;
  return cap.Plugins?.AppSignIn ?? null;
}

export function appSignInAvailable(): boolean {
  return plugin() !== null;
}

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

// Signs in (or, `link`, adds Lark to the signed-in account) through the
// system browser and moves the page on. false when the app can't (old build):
// the caller then navigates to /api/auth/sso/start as before.
export async function appLarkSignIn(link = false): Promise<boolean> {
  const p = plugin();
  if (!p) return false;
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  const start = new URL("/api/auth/sso/start", window.location.origin);
  start.searchParams.set("app", challenge);
  if (link) start.searchParams.set("link", "1");

  let back: URL;
  try {
    back = new URL((await p.signIn({ url: start.toString(), scheme: "abltranslate" })).url);
  } catch {
    return true; // closed by the user: stay on the page
  }
  const error = back.searchParams.get("error");
  const code = back.searchParams.get("code");
  if (!code) {
    const c = error ?? "invalid";
    window.location.href = link ? `/settings/account?error=${encodeURIComponent(c)}` : `/login?sso=${encodeURIComponent(c)}`;
    return true;
  }
  const res = await fetch("/api/auth/sso/handoff", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, verifier }),
  }).catch(() => null);
  const data = (await res?.json().catch(() => null)) as { redirect?: string } | null;
  const to = data?.redirect?.startsWith("/") ? data.redirect : link ? "/settings/account?error=unavailable" : "/login?sso=unavailable";
  window.location.href = to;
  return true;
}
