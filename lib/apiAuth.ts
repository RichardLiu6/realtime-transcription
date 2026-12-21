import { NextRequest, NextResponse } from "next/server";
import { tokenUser } from "@/lib/apiTokens";
import { meetingsAvailable } from "@/lib/meetings/db";
import { withinDailyLimit } from "@/lib/rateLimit";
import { redisPipeline, redisConfig } from "@/lib/redis";
import { accountMayUseApi } from "@/lib/accounts";

// Requests per token per day (a script can't hammer the database)
const DAILY_LIMIT = 2000;

// `/api/v1/*`: a personal API token instead of the login cookie
export async function apiUser(req: NextRequest): Promise<{ email: string; tokenId: string } | { response: NextResponse }> {
  if (!meetingsAvailable()) return { response: NextResponse.json({ error: "Not configured" }, { status: 503 }) };
  const user = await tokenUser(req).catch(() => null);
  if (!user) {
    return {
      response: NextResponse.json(
        { error: "Missing or invalid token: send Authorization: Bearer abl_…" },
        { status: 401, headers: { "WWW-Authenticate": "Bearer" } }
      ),
    };
  }
  // A token outlives the login: it works while its account is on the list,
  // an admin, or signed in through Lark within a week (lib/accounts.ts)
  const allowed = await accountMayUseApi(user.email);
  if (allowed === null) return { response: NextResponse.json({ error: "Try again later" }, { status: 503 }) };
  if (!allowed) return { response: NextResponse.json({ error: "Account no longer has access" }, { status: 403 }) };
  if (!(await withinDailyLimit("api", user.tokenId, DAILY_LIMIT))) {
    return { response: NextResponse.json({ error: "Daily limit reached" }, { status: 429 }) };
  }
  return { email: user.email, tokenId: user.tokenId };
}

// Reading a meeting while it is recorded (`/api/v1/meetings/live`, `?since=`)
// is switched on per account by an admin (liveApiAllowed)
export function liveForbidden(): NextResponse {
  return NextResponse.json(
    {
      error: "Reading meetings while they are recorded is not switched on for this account: ask an admin (admin page → 用户 → 实时读取)",
      code: "live_not_allowed",
    },
    { status: 403 }
  );
}

// Changes since a cursor (`?since=`): read on demand (owner's call
// 2026-12-21). Accounts other than admins get one such read per token every
// SINCE_EVERY_SECONDS (the recording page saves every 30 s, so nothing is
// lost); polling faster is for admins only.
export const SINCE_EVERY_SECONDS = 30;
const lastSince = new Map<string, number>();

// True when this token read changes less than SINCE_EVERY_SECONDS ago
// (and books this read otherwise)
export async function sinceTooSoon(tokenId: string): Promise<boolean> {
  if (redisConfig()) {
    try {
      const [r] = await redisPipeline([["SET", `since:${tokenId}`, "1", "NX", "EX", SINCE_EVERY_SECONDS]]);
      if (!r?.error) return r?.result !== "OK";
    } catch (error) {
      console.error("[api] since throttle: redis failed; using memory:", error);
    }
  }
  const now = Date.now();
  const last = lastSince.get(tokenId) ?? 0;
  if (now - last < SINCE_EVERY_SECONDS * 1000) return true;
  lastSince.set(tokenId, now);
  return false;
}

export function sinceTooSoonResponse(): NextResponse {
  return NextResponse.json(
    {
      error: `Read changes on demand: at most once every ${SINCE_EVERY_SECONDS} s (the meeting is saved every ${SINCE_EVERY_SECONDS} s)`,
      code: "too_frequent",
    },
    { status: 429, headers: { "Retry-After": String(SINCE_EVERY_SECONDS) } }
  );
}
