// 员工用平台（ABL AI Core，ai.americanbestlife.com）的 Lark 登录：谁能用由平台权限
// `translate.use` 决定（owner's call 2026-12-03）。外部人员仍用邮箱验证码（Edge Config 白名单）。
//   /api/auth/sso/start → 平台 /api/sso/translate?return=…&state=… → 平台签 60 秒一次性票
//   → /api/auth/sso/callback 验票（HS256，共用 TRANSLATE_SSO_SECRET；iss / aud / 过期；state 与
//   cookie 一致；jti 只用一次）→ 按邮箱发 auth_token。平台那边的代码：abl-ai-core
//   packages/core/src/gateway/sso.ts。
import { jwtVerify } from "jose";
import { NextRequest } from "next/server";
import { query, meetingsAvailable } from "@/lib/meetings/db";

export const SSO_STATE_COOKIE = "sso_state";
export const SSO_CALLBACK_PATH = "/api/auth/sso/callback";
// A Lark login lasts a week here (the email-code login: 15 days): taking the
// permission away in the platform reaches this site within a week at most
export const LARK_SESSION_DAYS = 7;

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
  email: string;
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
    const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
    if (!email || !email.includes("@") || payload.state !== state || typeof payload.sub !== "string" || typeof payload.jti !== "string") return null;
    return { email, name: typeof payload.name === "string" && payload.name ? payload.name : email, unionId: payload.sub, jti: payload.jti };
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

// Remembered so personal API tokens keep working for Lark users (they aren't
// on the Edge Config list): a token works while its owner signed in through
// Lark within the last LARK_SESSION_DAYS
export async function recordLarkLogin(t: LarkTicket): Promise<void> {
  if (!meetingsAvailable()) return;
  await query(
    `INSERT INTO lark_logins (email, union_id, name, last_login_at) VALUES ($1, $2, $3, now())
     ON CONFLICT (email) DO UPDATE SET union_id = $2, name = $3, last_login_at = now()`,
    [t.email, t.unionId, t.name]
  );
}

export async function recentLarkLogin(email: string): Promise<boolean> {
  if (!meetingsAvailable()) return false;
  const rows = await query<{ ok: boolean }>(
    `SELECT last_login_at > now() - make_interval(days => $2) AS ok FROM lark_logins WHERE email = $1`,
    [email.toLowerCase(), LARK_SESSION_DAYS]
  );
  return rows[0]?.ok === true;
}
