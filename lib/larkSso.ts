// 员工用平台（ABL AI Core，ai.americanbestlife.com）的 Lark 登录：谁能用由平台权限
// `translate.use` 决定（owner's call 2026-12-03）。外部人员仍用邮箱验证码（Edge Config 白名单）。
//   /api/auth/sso/start → 平台 /api/sso/translate?return=…&state=… → 平台签 60 秒一次性票
//   → /api/auth/sso/callback 验票（HS256，共用 TRANSLATE_SSO_SECRET；iss / aud / 过期；state 与
//   cookie 一致；jti 只用一次）→ 按 Lark union_id（平台的用户 ID）找账号（lib/accounts.ts）发
//   auth_token；邮箱可有可无（12-03 改：认人靠 ID，不靠邮箱）。平台那边的代码：abl-ai-core
//   packages/core/src/gateway/sso.ts。
import { jwtVerify } from "jose";
import { NextRequest, NextResponse } from "next/server";
export { LARK_SESSION_DAYS } from "@/lib/accounts";

export const SSO_STATE_COOKIE = "sso_state";
// Set by /start?link=1: the signed-in user is adding Lark to their account
export const SSO_LINK_COOKIE = "sso_link";
export const SSO_CALLBACK_PATH = "/api/auth/sso/callback";

export function ssoSecret(): string | null {
  const s = process.env.TRANSLATE_SSO_SECRET?.trim();
  return s && s.length >= 32 ? s : null;
}

export function platformUrl(): string {
  return (process.env.ABL_PLATFORM_URL || "https://ai.americanbestlife.com").replace(/\/+$/, "");
}

// This site's public origin as the browser sees it (the callback must match
// the platform's allowlist exactly)
export function publicOrigin(req: NextRequest): string {
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  const proto = req.headers.get("x-forwarded-proto") || req.nextUrl.protocol.replace(":", "");
  return host ? `${proto}://${host}` : req.nextUrl.origin;
}

export interface LarkTicket {
  // Lower-cased; null when Lark gave the platform none
  email: string | null;
  name: string;
  unionId: string;
  jti: string;
}

export async function verifyTicket(ticket: string, state: string, secret: string): Promise<LarkTicket | null> {
  try {
    const { payload } = await jwtVerify(ticket, new TextEncoder().encode(secret), {
      issuer: "abl-ai-core",
      audience: "abl-translate",
      algorithms: ["HS256"],
      maxTokenAge: "2m",
    });
    const raw = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
    const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw) ? raw : null;
    if (payload.state !== state || typeof payload.sub !== "string" || !payload.sub || typeof payload.jti !== "string") return null;
    const name = typeof payload.name === "string" && payload.name.trim() ? payload.name.trim().slice(0, 100) : email ?? "";
    return { email, name, unionId: payload.sub, jti: payload.jti };
  } catch {
    return null;
  }
}

// One use per ticket: Upstash Redis when configured (shared by every
// instance), else this instance's memory. The state cookie, cleared on use,
// already binds a ticket to the browser that asked for it.
const usedMemory = new Map<string, number>();
export async function claimTicket(jti: string): Promise<boolean> {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) {
    try {
      const res = await fetch(`${url}/set/${encodeURIComponent(`sso:jti:${jti}`)}/1/NX/EX/300`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      if (res.ok) return ((await res.json()) as { result?: string | null }).result === "OK";
    } catch (error) {
      console.error("[sso] redis failed; using memory:", error);
    }
  }
  const now = Date.now();
  for (const [k, t] of usedMemory) if (now - t > 300_000) usedMemory.delete(k);
  if (usedMemory.has(jti)) return false;
  usedMemory.set(jti, now);
  return true;
}

// --- The mobile app (owner's call 2026-12-04) ---
// In the app, Lark's pages run in the system's sign-in browser (iOS
// ASWebAuthenticationSession, Android's browser), not in the app's web view:
// Lark wants to open the Lark app, and a web view can't come back from that.
// That browser's cookies aren't the app's, so the callback doesn't sign in
// there: it keeps the checked ticket under a one-time code (2 minutes) and
// sends the browser to APP_SCHEME://sso?code=…; the app's page then trades
// the code at /api/auth/sso/handoff, and the login cookie lands in the app.
// The page made a secret (verifier) and gave /start only its SHA-256
// (`?app=<challenge>`): another app catching the code can't use it.
export const APP_SCHEME = "abltranslate";
export const SSO_APP_COOKIE = "sso_app";
const HANDOFF_SECONDS = 120;

export interface Handoff {
  unionId: string;
  name: string;
  email: string | null;
  link: boolean;
  challenge: string;
}

export const validChallenge = (c: string | null): c is string => !!c && /^[A-Za-z0-9_-]{43}$/.test(c);

export async function challengeOf(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return Buffer.from(digest).toString("base64url");
}

function redis(): { url: string; token: string } | null {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url, token } : null;
}

async function redisCommand(r: { url: string; token: string }, command: string[]): Promise<unknown> {
  const res = await fetch(r.url, {
    method: "POST",
    headers: { Authorization: `Bearer ${r.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(command),
    cache: "no-store",
  });
  const data = (await res.json().catch(() => null)) as { result?: unknown; error?: string } | null;
  if (!res.ok || data?.error) throw new Error(`redis ${res.status}: ${data?.error ?? ""}`);
  return data?.result ?? null;
}

const handoffMemory = new Map<string, { value: Handoff; until: number }>();

export async function putHandoff(code: string, value: Handoff): Promise<void> {
  const r = redis();
  if (r) {
    // The command as a JSON array (the value isn't put in the URL path)
    await redisCommand(r, ["SET", `sso:handoff:${code}`, JSON.stringify(value), "EX", String(HANDOFF_SECONDS)]);
    return;
  }
  handoffMemory.set(code, { value, until: Date.now() + HANDOFF_SECONDS * 1000 });
}

// Read and delete in one step: a code works once
export async function takeHandoff(code: string): Promise<Handoff | null> {
  const r = redis();
  if (r) {
    const result = await redisCommand(r, ["GETDEL", `sso:handoff:${code}`]);
    return typeof result === "string" ? (JSON.parse(result) as Handoff) : null;
  }
  const now = Date.now();
  for (const [k, v] of handoffMemory) if (v.until < now) handoffMemory.delete(k);
  const hit = handoffMemory.get(code);
  handoffMemory.delete(code);
  return hit ? hit.value : null;
}

// The last page in the sign-in browser: to the app (the system sheet closes
// on it). A page, not a bare redirect, so a browser that won't follow a
// redirect into an app still has a button.
export function backToAppPage(params: Record<string, string>): NextResponse {
  const url = `${APP_SCHEME}://sso?${new URLSearchParams(params)}`;
  const esc = url.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  const html = `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>ABL Translate</title>
<style>body{font-family:system-ui,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;color:#111827;text-align:center;padding:16px}
a{display:inline-block;margin-top:16px;padding:10px 18px;border-radius:8px;background:#111827;color:#fff;text-decoration:none;font-size:16px}</style></head>
<body><div><p>正在返回 App… / Returning to the app…</p><a href="${esc}">打开 ABL Translate / Open the app</a></div>
<script>location.replace(${JSON.stringify(url)})</script></body></html>`;
  return new NextResponse(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}
