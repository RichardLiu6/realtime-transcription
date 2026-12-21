// Usage and cost per user and month (Postgres `usage_monthly`), shown to
// admins only. Server only.
//
// - translate / provisional / summary: one row per model; tokens and the
//   exact cost OpenRouter reports with every response (`usage.cost`, USD)
// - stt: seconds of Soniox audio reported by the page on stop. Shown with a
//   list-price estimate only for months without Soniox's own per-user
//   figures (lib/sonioxUsage.ts), which replace it from attribution on
//
// Rows are incremented atomically (INSERT … ON CONFLICT DO UPDATE), and
// recorded with after() so the write completes after the response is sent.
//
// Batched (owner's call 2026-12-21: fewer database writes): with Redis, each
// use is added to one Redis hash (`usage:pending`) and the hash is written to
// Postgres at most once a minute — by the first use after a minute, and
// before every read (admin page, platform, account merge). A recording used
// to write a row about every second (provisional translations). Without
// Redis (local dev) each use is written at once, as before.

import { accountKey } from "@/lib/accounts";
import { after, type NextRequest } from "next/server";
import { verifyToken } from "@/lib/auth";
import { meetingsAvailable, query } from "@/lib/meetings/db";
import type { SonioxMonth } from "@/lib/sonioxUsage";
import { redisConfig, redisPipeline } from "@/lib/redis";

export type UsageKind = "translate" | "provisional" | "summary" | "terms" | "stt";

export const SONIOX_USD_PER_HOUR = 0.12;

export interface UsageDelta {
  kind: UsageKind;
  model?: string;
  calls?: number;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  seconds?: number;
}

// Tokens and cost from an OpenAI-SDK response via OpenRouter
export function openRouterUsage(usage: unknown): { inputTokens: number; outputTokens: number; costUsd: number } {
  const u = (usage ?? {}) as { prompt_tokens?: number; completion_tokens?: number; cost?: number };
  return {
    inputTokens: Number(u.prompt_tokens) || 0,
    outputTokens: Number(u.completion_tokens) || 0,
    costUsd: Number(u.cost) || 0,
  };
}

export function monthKey(date = new Date()): string {
  return date.toISOString().slice(0, 7); // UTC "2026-10"
}

const UPSERT = `INSERT INTO usage_monthly (email, month, kind, model, calls, input_tokens, output_tokens, cost_usd, seconds)
     SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::int[], $6::bigint[], $7::bigint[], $8::numeric[], $9::bigint[])
     ON CONFLICT (email, month, kind, model) DO UPDATE SET
       calls = usage_monthly.calls + EXCLUDED.calls,
       input_tokens = usage_monthly.input_tokens + EXCLUDED.input_tokens,
       output_tokens = usage_monthly.output_tokens + EXCLUDED.output_tokens,
       cost_usd = usage_monthly.cost_usd + EXCLUDED.cost_usd,
       seconds = usage_monthly.seconds + EXCLUDED.seconds`;

interface UsageRow {
  email: string;
  month: string;
  kind: string;
  model: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  seconds: number;
}

async function writeRows(rows: UsageRow[]): Promise<void> {
  if (rows.length === 0) return;
  await query(UPSERT, [
    rows.map((r) => r.email),
    rows.map((r) => r.month),
    rows.map((r) => r.kind),
    rows.map((r) => r.model),
    rows.map((r) => Math.round(r.calls)),
    rows.map((r) => Math.round(r.inputTokens)),
    rows.map((r) => Math.round(r.outputTokens)),
    rows.map((r) => r.costUsd),
    rows.map((r) => Math.round(r.seconds)),
  ]);
}

// --- The Redis buffer ---
const PENDING = "usage:pending";
// A flush in progress (or one that failed half-way: finished by the next)
const FLUSHING = "usage:flushing";
const FLUSH_LOCK = "usage:flush-lock";
// At most one flush a minute triggered by use
const FLUSH_DUE = "usage:flush-due";
const FLUSH_EVERY_SECONDS = 60;
const SEP = "\u001f";
const METRICS = ["calls", "inputTokens", "outputTokens", "costUsd", "seconds"] as const;

function rowOf(email: string, d: UsageDelta): UsageRow {
  return {
    email: accountKey(email),
    month: monthKey(),
    kind: d.kind,
    model: d.model ?? "",
    calls: d.calls ?? 1,
    inputTokens: d.inputTokens ?? 0,
    outputTokens: d.outputTokens ?? 0,
    costUsd: d.costUsd ?? 0,
    seconds: d.seconds ?? 0,
  };
}

export async function recordUsage(email: string, d: UsageDelta): Promise<void> {
  if (!email || !meetingsAvailable()) return;
  const row = rowOf(email, d);
  if (redisConfig()) {
    const key = [row.email, row.month, row.kind, row.model].join(SEP);
    const adds = METRICS.filter((m) => row[m]).map((m) => ["HINCRBYFLOAT", PENDING, `${key}${SEP}${m}`, row[m]]);
    try {
      const replies = await redisPipeline([...adds, ["SET", FLUSH_DUE, "1", "NX", "EX", FLUSH_EVERY_SECONDS]]);
      if (replies.slice(0, adds.length).every((r) => !r.error)) {
        // The first use after a minute writes what has added up
        if (replies[adds.length]?.result === "OK") await flushUsage();
        return;
      }
      console.error("[usage] redis refused an add; writing directly");
    } catch (error) {
      console.error("[usage] redis failed; writing directly:", error);
    }
  }
  await writeRows([row]);
}

// Writes what Redis has added up to Postgres. Called by the first use after a
// minute and before reading usage; never throws (logged). A flush that
// stopped half-way (FLUSHING left behind) is finished first, so nothing is
// lost; one that wrote to Postgres but didn't clear Redis would count twice.
export async function flushUsage(): Promise<void> {
  if (!redisConfig() || !meetingsAvailable()) return;
  try {
    const [lock] = await redisPipeline([["SET", FLUSH_LOCK, "1", "NX", "EX", 30]]);
    if (lock?.result !== "OK") return; // another instance is flushing
    try {
      for (let round = 0; round < 2; round++) {
        // A leftover first, else what is pending now (RENAMENX keeps a
        // leftover from being overwritten)
        const [moved, all] = await redisPipeline([
          ["RENAMENX", PENDING, FLUSHING],
          ["HGETALL", FLUSHING],
        ]);
        const fields = (all?.result as string[] | null) ?? [];
        if (fields.length === 0) break;
        const rows = new Map<string, UsageRow>();
        for (let i = 0; i + 1 < fields.length; i += 2) {
          const parts = fields[i].split(SEP);
          if (parts.length !== 5) continue;
          const [email, month, kind, model, metric] = parts;
          const key = [email, month, kind, model].join(SEP);
          let r = rows.get(key);
          if (!r) {
            r = { email, month, kind, model, calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, seconds: 0 };
            rows.set(key, r);
          }
          if ((METRICS as readonly string[]).includes(metric)) r[metric as (typeof METRICS)[number]] += Number(fields[i + 1]) || 0;
        }
        await writeRows([...rows.values()]);
        await redisPipeline([["DEL", FLUSHING]]);
        // Moved the pending hash: done. Finished a leftover: once more for
        // what is pending
        if (moved?.result === 1) break;
      }
    } finally {
      await redisPipeline([["DEL", FLUSH_LOCK]]).catch(() => {});
    }
  } catch (error) {
    console.error("[usage] flush failed (kept in Redis, retried later):", error);
  }
}

// Record for the logged-in user of this request, after the response
export function trackUsage(req: NextRequest, d: UsageDelta): void {
  const token = req.cookies.get("auth_token")?.value;
  if (!token || !meetingsAvailable()) return;
  after(async () => {
    try {
      const payload = await verifyToken(token);
      if (typeof payload?.email === "string") await recordUsage(payload.email, d);
    } catch (error) {
      console.error("[usage] record failed:", error);
    }
  });
}

export interface UserUsage {
  email: string;
  sttSeconds: number;
  translateCalls: number;
  provisionalCalls: number;
  summaryCalls: number;
  inputTokens: number;
  outputTokens: number;
  llmCostUsd: number;
  sttCostUsd: number; // Soniox's figure, or the list-price estimate
  totalUsd: number;
  models: { model: string; calls: number; inputTokens: number; outputTokens: number; costUsd: number }[];
}

function emptyUser(email: string): UserUsage {
  return {
    email,
    sttSeconds: 0,
    translateCalls: 0,
    provisionalCalls: 0,
    summaryCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
    llmCostUsd: 0,
    sttCostUsd: 0,
    totalUsd: 0,
    models: [],
  };
}

// Admin: one month, per user, most expensive first. With Soniox figures
// for the month (`soniox.attributed`), transcription minutes and cost are
// Soniox's, and requests without a user show as the email "" row.
export async function usageForMonth(
  month: string,
  soniox: SonioxMonth | null = null
): Promise<{ months: string[]; users: UserUsage[] }> {
  await flushUsage();
  const [months, rows] = await Promise.all([
    query<{ month: string }>(`SELECT DISTINCT month FROM usage_monthly ORDER BY month DESC LIMIT 36`),
    query<{
      email: string;
      kind: UsageKind;
      model: string;
      calls: number;
      input_tokens: string;
      output_tokens: string;
      cost_usd: string;
      seconds: string;
    }>(`SELECT * FROM usage_monthly WHERE month = $1`, [month]),
  ]);
  const byUser = new Map<string, UserUsage>();
  for (const r of rows) {
    let u = byUser.get(r.email);
    if (!u) {
      u = emptyUser(r.email);
      byUser.set(r.email, u);
    }
    const inTok = Number(r.input_tokens);
    const outTok = Number(r.output_tokens);
    const cost = Number(r.cost_usd);
    if (r.kind === "stt") {
      u.sttSeconds += Number(r.seconds);
      continue;
    }
    if (r.kind === "translate") u.translateCalls += r.calls;
    else if (r.kind === "provisional") u.provisionalCalls += r.calls;
    else if (r.kind === "summary") u.summaryCalls += r.calls;
    u.inputTokens += inTok;
    u.outputTokens += outTok;
    u.llmCostUsd += cost;
    const m = u.models.find((x) => x.model === r.model);
    if (m) {
      m.calls += r.calls;
      m.inputTokens += inTok;
      m.outputTokens += outTok;
      m.costUsd += cost;
    } else {
      u.models.push({ model: r.model, calls: r.calls, inputTokens: inTok, outputTokens: outTok, costUsd: cost });
    }
  }
  const actual = soniox?.attributed ? soniox.byRef : null;
  if (actual) {
    for (const email of actual.keys()) if (!byUser.has(email)) byUser.set(email, emptyUser(email));
  }
  const users = Array.from(byUser.values()).map((u) => {
    const billed = actual?.get(u.email);
    const sttCostUsd = actual ? (billed?.costUsd ?? 0) : (u.sttSeconds / 3600) * SONIOX_USD_PER_HOUR;
    return {
      ...u,
      sttSeconds: actual ? Math.round((billed?.audioMs ?? 0) / 1000) : u.sttSeconds,
      sttCostUsd,
      totalUsd: u.llmCostUsd + sttCostUsd,
      models: u.models.sort((a, b) => b.costUsd - a.costUsd),
    };
  });
  users.sort((a, b) => b.totalUsd - a.totalUsd);
  return { months: months.map((m) => m.month), users };
}
