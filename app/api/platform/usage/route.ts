import { createHmac, timingSafeEqual } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { meetingsAvailable } from "@/lib/meetings/db";
import { monthKey, usageForMonth } from "@/lib/usage";
import { sonioxUsageAvailable, sonioxUsageForMonth } from "@/lib/sonioxUsage";
import { larkIdOf, listAccounts } from "@/lib/accounts";
import { ssoSecret } from "@/lib/larkSso";

// For the ABL platform (abl-ai-core, its 员工与权限 page): each Lark-linked
// account's usage in one month, keyed by the Lark union_id — the platform's
// user id, the link between the two systems (each keeps its own database).
//   GET /api/platform/usage?month=YYYY-MM
//   Authorization: Bearer base64url(HMAC-SHA256(TRANSLATE_SSO_SECRET, "abl-translate-usage-v1"))
// Public in middleware; the token is checked here. Read-only, no meeting content.
const TOKEN_MESSAGE = "abl-translate-usage-v1";

function usageToken(secret: string): string {
  return createHmac("sha256", secret).update(TOKEN_MESSAGE).digest("base64url");
}

function authorized(req: NextRequest, secret: string): boolean {
  const got = Buffer.from((req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, ""));
  const want = Buffer.from(usageToken(secret));
  return got.length === want.length && timingSafeEqual(got, want);
}

const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;

export async function GET(req: NextRequest) {
  const secret = ssoSecret();
  if (!secret || !meetingsAvailable()) return NextResponse.json({ error: "not configured" }, { status: 503 });
  if (!authorized(req, secret)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
  }
  const asked = req.nextUrl.searchParams.get("month") ?? "";
  const month = /^\d{4}-\d{2}$/.test(asked) ? asked : monthKey();
  try {
    // Soniox's actual figures as last copied (the admin page and the daily
    // cron refresh the copy); else the list-price estimate
    const soniox = sonioxUsageAvailable() ? await sonioxUsageForMonth(month).catch(() => null) : null;
    const [{ users }, accounts] = await Promise.all([usageForMonth(month, soniox), listAccounts()]);
    const byId = new Map(users.map((u) => [u.email, u]));
    const out = [];
    for (const a of accounts) {
      const unionId = larkIdOf(a);
      if (!unionId) continue;
      const u = byId.get(a.id);
      out.push({
        unionId,
        name: a.name,
        sttMinutes: round((u?.sttSeconds ?? 0) / 60, 1),
        translateCalls: u?.translateCalls ?? 0,
        provisionalCalls: u?.provisionalCalls ?? 0,
        summaryCalls: u?.summaryCalls ?? 0,
        inputTokens: u?.inputTokens ?? 0,
        outputTokens: u?.outputTokens ?? 0,
        translateCostUsd: round(u?.llmCostUsd ?? 0, 6),
        sttCostUsd: round(u?.sttCostUsd ?? 0, 6),
        totalCostUsd: round(u?.totalUsd ?? 0, 6),
      });
    }
    console.log(`[platform-usage] month=${month} users=${out.length}`);
    return NextResponse.json({ month, users: out }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[platform-usage] failed:", error);
    return NextResponse.json({ error: "unavailable" }, { status: 503 });
  }
}
