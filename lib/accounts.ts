// Accounts (owner's call 2026-12-03): one account per person, several ways to
// sign in — an email code (people on this site's own list) and Lark through
// the ABL platform (its permission `translate.use`; the platform's user id,
// the Lark union_id, is the link between the two systems). More kinds (a
// phone number) can be added as rows of account_logins.
//
// The account id is what every other table stores in its "email" column and
// what the login cookie carries as `email` (and `uid`): accounts that existed
// before (an email on the old Edge Config list) keep their email as id, so no
// data moved; new accounts get "u_…". Treat it as opaque — the emails someone
// signs in with are in account_logins.
//
// Without a database (local development) the old Edge Config list stands in:
// every listed email is an account whose id is the email.
import { randomBytes } from "crypto";
import type { NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { signToken } from "@/lib/auth";
import { getAuthUsers, getDefaultModel } from "@/lib/edge-config";
import { cheaperModel, isSupportedModel } from "@/lib/models";
import { peekOnce, putOnce, takeOnce } from "@/lib/oneTime";
import { meetingsAvailable, query, transaction } from "@/lib/meetings/db";

export type LoginKind = "email" | "lark";
export interface AccountLogin {
  kind: LoginKind;
  value: string;
}
export interface Account {
  id: string;
  name: string;
  // On this site's own list: may sign in with an email code (people outside
  // ABL's Lark). Lark users are allowed by the platform instead.
  listed: boolean;
  role: "user" | "admin";
  model: string | null;
  aiTerms: boolean;
  // Reading own meetings while they are recorded (API / CLI `meetings live`):
  // an admin switches it on per account (owner's call 2026-12-21)
  liveApi: boolean;
  createdAt: string;
  lastLoginAt: string | null;
  lastLarkLoginAt: string | null;
  logins: AccountLogin[];
}

// A Lark login lasts a week (an email-code login: 15 days); a personal API
// token of a Lark-only account works while its owner signed in within it
export const LARK_SESSION_DAYS = 7;
export const EMAIL_SESSION_DAYS = 15;
// The admin password (emergency way in): a day, like the admin page cookie
export const PASSWORD_SESSION_DAYS = 1;

export const normalizeEmail = (email: string) => email.trim().toLowerCase();
// How an account id is stored: old ids (emails) lower-cased, "u_…" as is
export const accountKey = (id: string) => (id.includes("@") ? id.toLowerCase() : id);
const isEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

interface AccountRow {
  id: string;
  name: string;
  listed: boolean;
  role: string;
  model: string | null;
  ai_terms: boolean;
  live_api: boolean | null;
  created_at: Date;
  last_login_at: Date | null;
  last_lark_login_at: Date | null;
  logins: AccountLogin[] | null;
}

const SELECT = `SELECT a.*, COALESCE(
  (SELECT json_agg(json_build_object('kind', l.kind, 'value', l.value) ORDER BY l.kind, l.created_at)
   FROM account_logins l WHERE l.account_id = a.id), '[]') AS logins FROM accounts a`;

function toAccount(r: AccountRow): Account {
  return {
    id: r.id,
    name: r.name,
    listed: r.listed,
    role: r.role === "admin" ? "admin" : "user",
    model: r.model,
    aiTerms: r.ai_terms,
    liveApi: r.live_api === true,
    createdAt: r.created_at.toISOString(),
    lastLoginAt: r.last_login_at?.toISOString() ?? null,
    lastLarkLoginAt: r.last_lark_login_at?.toISOString() ?? null,
    logins: r.logins ?? [],
  };
}

// --- One-time import of the old Edge Config list ---

let imported: Promise<void> | null = null;
async function ensureImported(): Promise<void> {
  imported ??= (async () => {
    const done = await query<{ key: string }>(`SELECT key FROM sync_state WHERE key = 'accounts_import'`);
    if (done.length) return;
    // Read before the transaction (a network call); without Edge Config there
    // is nothing to import
    const users = process.env.EDGE_CONFIG ? await getAuthUsers() : {};
    await transaction(async (c) => {
      await c.query(`SELECT pg_advisory_xact_lock(hashtext('accounts_import'))`);
      const again = await c.query(`SELECT 1 FROM sync_state WHERE key = 'accounts_import'`);
      if (again.rowCount) return;
      for (const [rawEmail, u] of Object.entries(users)) {
        const email = normalizeEmail(rawEmail);
        if (!isEmail(email)) continue;
        const created = u.addedAt && !Number.isNaN(Date.parse(u.addedAt)) ? u.addedAt : new Date().toISOString();
        await c.query(
          `INSERT INTO accounts (id, name, listed, model, ai_terms, created_at) VALUES ($1, $2, true, $3, $4, $5)
           ON CONFLICT (id) DO NOTHING`,
          [email, u.name ?? "", u.model ?? null, u.aiTerms === true, created]
        );
        await c.query(
          `INSERT INTO account_logins (kind, value, account_id) VALUES ('email', $1, $1) ON CONFLICT DO NOTHING`,
          [email]
        );
      }
      await c.query(`INSERT INTO sync_state (key, synced_to) VALUES ('accounts_import', now())`);
      console.log(`[accounts] imported ${Object.keys(users).length} users from Edge Config`);
    });
  })().catch((e) => {
    imported = null;
    throw e;
  });
  return imported;
}

async function db() {
  await ensureImported();
}

// --- Reading ---

export async function getAccount(id: string): Promise<Account | null> {
  if (!id) return null;
  if (!meetingsAvailable()) {
    const u = (await getAuthUsers().catch(() => ({})))[id as never] as { name?: string; model?: string; aiTerms?: boolean; addedAt?: string } | undefined;
    if (!u) return null;
    return {
      id,
      name: u.name ?? "",
      listed: true,
      role: "user",
      model: u.model ?? null,
      aiTerms: u.aiTerms === true,
      liveApi: false,
      createdAt: u.addedAt ?? "",
      lastLoginAt: null,
      lastLarkLoginAt: null,
      logins: [{ kind: "email", value: id }],
    };
  }
  await db();
  const rows = await query<AccountRow>(`${SELECT} WHERE a.id = $1`, [id]);
  return rows[0] ? toAccount(rows[0]) : null;
}

export async function accountForLogin(kind: LoginKind, value: string): Promise<Account | null> {
  const v = kind === "email" ? normalizeEmail(value) : value;
  if (!meetingsAvailable()) return kind === "email" ? getAccount(v) : null;
  await db();
  const rows = await query<AccountRow>(
    `${SELECT} WHERE a.id = (SELECT account_id FROM account_logins WHERE kind = $1 AND value = $2)`,
    [kind, v]
  );
  return rows[0] ? toAccount(rows[0]) : null;
}

export async function listAccounts(): Promise<Account[]> {
  if (!meetingsAvailable()) {
    const users = await getAuthUsers();
    return Promise.all(Object.keys(users).map((e) => getAccount(e))).then((a) => a.filter((x): x is Account => !!x));
  }
  await db();
  const rows = await query<AccountRow>(`${SELECT} ORDER BY a.created_at`);
  return rows.map(toAccount);
}

export const emailsOf = (a: Account) => a.logins.filter((l) => l.kind === "email").map((l) => l.value);
export const larkIdOf = (a: Account) => a.logins.find((l) => l.kind === "lark")?.value ?? null;

// Meetings shared with any of these see them: the account id, and every
// email it signs in with (a share is made to an email address)
export async function shareKeys(accountId: string): Promise<string[]> {
  if (!accountId || accountId === "guest") return [];
  const a = await getAccount(accountId).catch(() => null);
  return [...new Set([accountId, ...(a ? emailsOf(a) : [])])];
}

// Translation model: per account, cached a minute per instance (the translate
// route asks on every call, provisional ones included)
const modelCache = new Map<string, { model: string; at: number }>();
export async function accountModel(accountId: string): Promise<string> {
  const hit = modelCache.get(accountId);
  if (hit && Date.now() - hit.at < 60_000) return hit.model;
  const a = await getAccount(accountId);
  const model = isSupportedModel(a?.model) ? a.model : getDefaultModel();
  modelCache.set(accountId, { model, at: Date.now() });
  return model;
}

// AI-suggested terms: admins always, meeting-code guests never, others when an
// admin switched it on. The database unreadable → no.
export async function canUseAiTerms(user: { [claim: string]: unknown }): Promise<boolean> {
  // The role is read from the account, not the cookie: a cookie lives up to
  // 15 days, and an admin role taken away must stop counting at once
  const id = sessionAccountId(user);
  if (user.role === "guest" || !id) return false;
  try {
    const a = await getAccount(id);
    return a?.role === "admin" || a?.aiTerms === true;
  } catch (error) {
    console.error("[ai-terms] access check failed:", error);
    return false;
  }
}

// Reading meetings while they are recorded (live heartbeat on the recording
// page, `GET /api/v1/meetings/live`, `?since=`): admins always, others when an
// admin switched it on. The database unreadable → no.
export async function liveApiAllowed(accountId: string): Promise<boolean> {
  // The old data-less admin-password session (like accountMayUseApi)
  if (accountId === "admin") return true;
  try {
    const a = await getAccount(accountId);
    return a?.role === "admin" || a?.liveApi === true;
  } catch (error) {
    console.error("[live-api] access check failed:", error);
    return false;
  }
}

// An admin account (the old admin-password session counts). The database
// unreadable → no.
export async function isAdminAccount(accountId: string): Promise<boolean> {
  if (accountId === "admin") return true;
  try {
    return (await getAccount(accountId))?.role === "admin";
  } catch {
    return false;
  }
}

export async function canUseLiveApi(user: { [claim: string]: unknown }): Promise<boolean> {
  const id = sessionAccountId(user);
  if (user.role === "guest" || !id) return false;
  return liveApiAllowed(id);
}

// A personal API token outlives the login: it works while its account is on
// the list, is an admin, or signed in through Lark within a week. null = the
// database couldn't be read.
export async function accountMayUseApi(accountId: string): Promise<boolean | null> {
  if (accountId === "admin") return true;
  if (!meetingsAvailable() && !process.env.EDGE_CONFIG) return true;
  try {
    const a = await getAccount(accountId);
    if (!a) return false;
    if (a.listed || a.role === "admin") return true;
    return !!a.lastLarkLoginAt && Date.now() - Date.parse(a.lastLarkLoginAt) < LARK_SESSION_DAYS * 86_400_000;
  } catch {
    return null;
  }
}

// --- Session ---

// The account a login cookie is for (older cookies carry only `email`)
export function sessionAccountId(payload: { [claim: string]: unknown } | null | undefined): string {
  const id = payload?.uid ?? payload?.email;
  return typeof id === "string" ? id : "";
}

export async function setSession(res: NextResponse, a: Account, via: "email" | "lark" | "password"): Promise<void> {
  const days = via === "lark" ? LARK_SESSION_DAYS : via === "password" ? PASSWORD_SESSION_DAYS : EMAIL_SESSION_DAYS;
  const claims: Record<string, unknown> = {
    // `email` is the account id: everything that keys data reads this claim
    email: a.id,
    uid: a.id,
    name: a.name || emailsOf(a)[0] || a.id,
    via,
  };
  if (a.role === "admin") claims.role = "admin";
  const token = await signToken(claims, `${days}d`);
  res.cookies.set("auth_token", token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 60 * 60 * 24 * days,
    path: "/",
  });
}

// --- Writing ---

const newId = () => `u_${randomBytes(9).toString("base64url")}`;

async function touchLogin(c: PoolClient, id: string, lark: boolean): Promise<void> {
  await c.query(
    `UPDATE accounts SET last_login_at = now()${lark ? ", last_lark_login_at = now()" : ""} WHERE id = $1`,
    [id]
  );
}

// Sign-in with an email code: the account that signs in with this email,
// if it may (on the list). Recorded as a login.
export async function emailSignIn(email: string): Promise<Account | null> {
  const a = await accountForLogin("email", email);
  if (!a || !a.listed) return null;
  if (meetingsAvailable()) await transaction((c) => touchLogin(c, a.id, false));
  return a;
}

export async function mayGetEmailCode(email: string): Promise<boolean> {
  const a = await accountForLogin("email", email);
  return !!a?.listed;
}

// Sign-in through Lark (a verified ticket: the platform checked translate.use).
// The account with this Lark id; else the one with the ticket's email (Lark
// gets linked to it); else a new account.
export async function larkSignIn(t: { unionId: string; name: string; email: string | null }): Promise<Account> {
  if (!meetingsAvailable()) throw new Error("Lark sign-in needs the database");
  await db();
  const id = await transaction(async (c) => {
    await c.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`lark:${t.unionId}`]);
    const byLark = await c.query<{ account_id: string }>(
      `SELECT account_id FROM account_logins WHERE kind = 'lark' AND value = $1`,
      [t.unionId]
    );
    let id = byLark.rows[0]?.account_id;
    if (!id && t.email) {
      const byEmail = await c.query<{ account_id: string }>(
        `SELECT account_id FROM account_logins WHERE kind = 'email' AND value = $1`,
        [t.email]
      );
      id = byEmail.rows[0]?.account_id;
      if (id) await c.query(`INSERT INTO account_logins (kind, value, account_id) VALUES ('lark', $1, $2)`, [t.unionId, id]);
    }
    if (!id) {
      id = newId();
      await c.query(`INSERT INTO accounts (id, name) VALUES ($1, $2)`, [id, t.name]);
      await c.query(`INSERT INTO account_logins (kind, value, account_id) VALUES ('lark', $1, $2)`, [t.unionId, id]);
      if (t.email) {
        await c.query(
          `INSERT INTO account_logins (kind, value, account_id) VALUES ('email', $1, $2) ON CONFLICT DO NOTHING`,
          [t.email, id]
        );
      }
    }
    // Lark's name for people who don't have one here (a name set in the
    // admin page wins)
    await c.query(`UPDATE accounts SET name = $2 WHERE id = $1 AND name = ''`, [id, t.name]);
    await touchLogin(c, id, true);
    return id;
  });
  return (await getAccount(id))!;
}

// Moves everything of account `from` to `into` and removes `from`. Run when
// someone proves a sign-in (email code, Lark) that belongs to another account:
// it was theirs too.
async function mergeInto(c: PoolClient, from: string, into: string): Promise<void> {
  if (from === into) return;
  await c.query(`UPDATE meetings SET owner_email = $2 WHERE owner_email = $1`, [from, into]);
  await c.query(
    `INSERT INTO meeting_shares (meeting_id, email, created_at)
     SELECT meeting_id, $2, created_at FROM meeting_shares WHERE email = $1 ON CONFLICT DO NOTHING`,
    [from, into]
  );
  await c.query(`DELETE FROM meeting_shares WHERE email = $1`, [from]);
  // Own meetings aren't shared with oneself
  await c.query(
    `DELETE FROM meeting_shares s USING meetings m WHERE s.meeting_id = m.id AND m.owner_email = $1 AND s.email = $1`,
    [into]
  );
  await c.query(
    `INSERT INTO usage_monthly (email, month, kind, model, calls, input_tokens, output_tokens, cost_usd, seconds)
     SELECT $2, month, kind, model, calls, input_tokens, output_tokens, cost_usd, seconds FROM usage_monthly WHERE email = $1
     ON CONFLICT (email, month, kind, model) DO UPDATE SET
       calls = usage_monthly.calls + EXCLUDED.calls,
       input_tokens = usage_monthly.input_tokens + EXCLUDED.input_tokens,
       output_tokens = usage_monthly.output_tokens + EXCLUDED.output_tokens,
       cost_usd = usage_monthly.cost_usd + EXCLUDED.cost_usd,
       seconds = usage_monthly.seconds + EXCLUDED.seconds`,
    [from, into]
  );
  await c.query(`DELETE FROM usage_monthly WHERE email = $1`, [from]);
  await c.query(`UPDATE soniox_usage SET client_ref = $2 WHERE client_ref = $1`, [from, into]);
  await c.query(`UPDATE user_term_packs SET email = $2 WHERE email = $1`, [from, into]);
  await c.query(`UPDATE api_tokens SET email = $2 WHERE email = $1`, [from, into]);
  await c.query(`UPDATE feedback SET email = $2 WHERE email = $1`, [from, into]);
  await c.query(`UPDATE account_logins SET account_id = $2 WHERE account_id = $1`, [from, into]);
  // The cheaper of the two models (users don't choose them; owner's call
  // 2026-12-05)
  const models = await c.query<{ id: string; model: string | null }>(`SELECT id, model FROM accounts WHERE id = ANY($1)`, [[from, into]]);
  const modelOf = (id: string) => models.rows.find((r) => r.id === id)?.model ?? null;
  // (`from` may be no account at all: the old "admin" session, claimAdminData)
  const model = models.rows.some((r) => r.id === from) ? cheaperModel(modelOf(into), modelOf(from)) : modelOf(into);
  // Keep the more: on the list, admin, AI terms; the name of `into` unless it
  // has none
  await c.query(
    `UPDATE accounts a SET
       listed = a.listed OR f.listed,
       role = CASE WHEN a.role = 'admin' OR f.role = 'admin' THEN 'admin' ELSE a.role END,
       ai_terms = a.ai_terms OR f.ai_terms,
       live_api = a.live_api OR f.live_api,
       model = $3,
       name = CASE WHEN a.name = '' THEN f.name ELSE a.name END,
       created_at = LEAST(a.created_at, f.created_at),
       last_lark_login_at = GREATEST(a.last_lark_login_at, f.last_lark_login_at)
     FROM accounts f WHERE a.id = $2 AND f.id = $1`,
    [from, into, model]
  );
  await c.query(`DELETE FROM accounts WHERE id = $1`, [from]);
  console.log(`[accounts] merged an account into another`);
}

// Adds a proven sign-in to an account. If it belonged to another account,
// that account is merged in (its meetings, tokens, usage come along).
// Returns whether an account was merged.
export async function linkLogin(
  accountId: string,
  kind: LoginKind,
  rawValue: string,
  opts: { confirmMerge?: boolean } = {}
): Promise<{ merged: boolean; pendingFrom?: string }> {
  if (!meetingsAvailable()) throw new Error("Linking needs the database");
  await db();
  const value = kind === "email" ? normalizeEmail(rawValue) : rawValue;
  if (opts.confirmMerge) await flushUsageFirst();
  return transaction(async (c) => {
    await c.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`${kind}:${value}`]);
    const cur = await c.query<{ account_id: string }>(
      `SELECT account_id FROM account_logins WHERE kind = $1 AND value = $2`,
      [kind, value]
    );
    const owner = cur.rows[0]?.account_id;
    if (owner === accountId) return { merged: false };
    // One Lark id per account: linking a second one replaces nothing silently
    if (kind === "lark") {
      const has = await c.query(`SELECT 1 FROM account_logins WHERE account_id = $1 AND kind = 'lark'`, [accountId]);
      if (has.rowCount) throw new AccountError("lark_taken");
    }
    if (owner) {
      // Another account: merged only once the user said yes (they see what
      // it holds first: pendingMerge / mergeSummary)
      if (!opts.confirmMerge) return { merged: false, pendingFrom: owner };
      await mergeInto(c, owner, accountId);
      return { merged: true };
    }
    await c.query(`INSERT INTO account_logins (kind, value, account_id) VALUES ($1, $2, $3)`, [kind, value, accountId]);
    if (kind === "lark") await touchLogin(c, accountId, true);
    return { merged: false };
  });
}

export class AccountError extends Error {
  constructor(public code: "lark_taken" | "last_login" | "not_found" | "exists" | "bad_email") {
    super(code);
  }
}

// Removes a way to sign in (not the last one)
export async function unlinkLogin(accountId: string, kind: LoginKind, value: string): Promise<void> {
  await db();
  await transaction(async (c) => {
    const n = await c.query(`SELECT count(*)::int AS n FROM account_logins WHERE account_id = $1`, [accountId]);
    if ((n.rows[0] as { n: number }).n <= 1) throw new AccountError("last_login");
    const r = await c.query(`DELETE FROM account_logins WHERE account_id = $1 AND kind = $2 AND value = $3`, [accountId, kind, value]);
    if (!r.rowCount) throw new AccountError("not_found");
  });
}

// --- Admin ---

// Puts an email on the list: its account if it has one, else a new account
// whose id is the email (so data an earlier account of it left reattaches)
export async function addListedEmail(rawEmail: string, name: string): Promise<Account> {
  const email = normalizeEmail(rawEmail);
  if (!isEmail(email)) throw new AccountError("bad_email");
  await db();
  const id = await transaction(async (c) => {
    await c.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`email:${email}`]);
    const cur = await c.query<{ account_id: string }>(
      `SELECT account_id FROM account_logins WHERE kind = 'email' AND value = $1`,
      [email]
    );
    const existing = cur.rows[0]?.account_id;
    if (existing) {
      const r = await c.query(`UPDATE accounts SET listed = true, name = CASE WHEN $2 = '' THEN name ELSE $2 END WHERE id = $1 AND NOT listed`, [existing, name]);
      if (!r.rowCount) throw new AccountError("exists");
      return existing;
    }
    const taken = await c.query(`SELECT 1 FROM accounts WHERE id = $1`, [email]);
    const id = taken.rowCount ? newId() : email;
    await c.query(`INSERT INTO accounts (id, name, listed) VALUES ($1, $2, true)`, [id, name]);
    await c.query(`INSERT INTO account_logins (kind, value, account_id) VALUES ('email', $1, $2)`, [email, id]);
    return id;
  });
  return (await getAccount(id))!;
}

export async function updateAccount(
  id: string,
  patch: { name?: string; listed?: boolean; role?: "user" | "admin"; model?: string | null; aiTerms?: boolean; liveApi?: boolean }
): Promise<Account | null> {
  await db();
  const sets: string[] = [];
  const vals: unknown[] = [id];
  const add = (col: string, v: unknown) => {
    vals.push(v);
    sets.push(`${col} = $${vals.length}`);
  };
  if (patch.name !== undefined) add("name", patch.name);
  if (patch.listed !== undefined) add("listed", patch.listed);
  if (patch.role !== undefined) add("role", patch.role);
  if (patch.model !== undefined) add("model", patch.model);
  if (patch.aiTerms !== undefined) add("ai_terms", patch.aiTerms);
  if (patch.liveApi !== undefined) add("live_api", patch.liveApi);
  if (sets.length) await query(`UPDATE accounts SET ${sets.join(", ")} WHERE id = $1`, vals);
  modelCache.delete(id);
  return getAccount(id);
}

// Removes the account and its sign-ins; its meetings and usage stay (as when
// someone was taken off the old list) and come back if the email is added again
export async function deleteAccount(id: string): Promise<boolean> {
  await db();
  const r = await query(`DELETE FROM accounts WHERE id = $1 RETURNING id`, [id]);
  modelCache.delete(id);
  return r.length > 0;
}

// Names for ids shown in the admin page (usage, feedback): "name · email"
export async function accountLabels(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const a of await listAccounts().catch(() => [] as Account[])) {
    out.set(a.id, [a.name, emailsOf(a)[0] ?? (larkIdOf(a) ? "Lark" : "")].filter(Boolean).join(" · "));
  }
  return out;
}

// --- A merge waiting for the user's yes (owner's call 2026-12-05) ---
// A proven sign-in (email code, Lark) that belongs to another account isn't
// merged at once: the account page shows what that account holds and asks.
// The proof is kept 10 minutes under a random token, for this account only.
const PENDING_MERGE_SECONDS = 600;
interface PendingMerge {
  accountId: string;
  kind: LoginKind;
  value: string;
}

export async function pendingMerge(accountId: string, kind: LoginKind, value: string): Promise<string> {
  const token = randomBytes(24).toString("base64url");
  const v = kind === "email" ? normalizeEmail(value) : value;
  await putOnce(`merge:${token}`, { accountId, kind, value: v } satisfies PendingMerge, PENDING_MERGE_SECONDS);
  return token;
}

export interface MergeSummary {
  name: string;
  emails: string[];
  lark: boolean;
  meetings: number;
  termPacks: number;
  apiTokens: number;
  admin: boolean;
  aiTerms: boolean;
}

async function summaryOf(id: string): Promise<MergeSummary | null> {
  const a = await getAccount(id);
  if (!a) return null;
  const [counts] = await query<{ meetings: string; packs: string; tokens: string }>(
    `SELECT (SELECT count(*) FROM meetings WHERE owner_email = $1) AS meetings,
            (SELECT count(*) FROM user_term_packs WHERE email = $1) AS packs,
            (SELECT count(*) FROM api_tokens WHERE email = $1) AS tokens`,
    [id]
  );
  return {
    name: a.name,
    emails: emailsOf(a),
    lark: !!larkIdOf(a),
    meetings: Number(counts?.meetings ?? 0),
    termPacks: Number(counts?.packs ?? 0),
    apiTokens: Number(counts?.tokens ?? 0),
    admin: a.role === "admin",
    aiTerms: a.aiTerms,
  };
}

// What the other account holds, for the signed-in account that asked
export async function mergeSummary(token: string, accountId: string): Promise<MergeSummary | null> {
  const p = await peekOnce<PendingMerge>(`merge:${token}`);
  if (!p || p.accountId !== accountId) return null;
  const owner = await accountForLogin(p.kind, p.value);
  return owner && owner.id !== accountId ? summaryOf(owner.id) : null;
}

// The user said yes: link (and merge). null when the token is unknown,
// expired or not this account's.
export async function confirmMerge(token: string, accountId: string): Promise<{ merged: boolean } | null> {
  const p = await peekOnce<PendingMerge>(`merge:${token}`);
  if (!p || p.accountId !== accountId) return null;
  await takeOnce(`merge:${token}`);
  const r = await linkLogin(accountId, p.kind, p.value, { confirmMerge: true });
  return { merged: r.merged };
}

// --- The admin password's account (owner's call 2026-12-05) ---
// Signing in with the admin password enters this account (its meetings, its
// settings, admin), so the password is one more way into the owner's own
// account. Set in the admin page; unset, the only admin account. None (or
// the database down): the old data-less "admin" session. A chosen account
// that is no longer an admin doesn't count.
const PASSWORD_ACCOUNT_KEY = "admin_password_account";

export async function passwordAccountSetting(): Promise<string | null> {
  const rows = await query<{ value: string }>(`SELECT value FROM app_settings WHERE key = $1`, [PASSWORD_ACCOUNT_KEY]);
  return rows[0]?.value ?? null;
}

export async function setPasswordAccount(id: string | null): Promise<void> {
  if (id === null) {
    await query(`DELETE FROM app_settings WHERE key = $1`, [PASSWORD_ACCOUNT_KEY]);
    return;
  }
  await query(
    `INSERT INTO app_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [PASSWORD_ACCOUNT_KEY, id]
  );
}

export async function passwordAccount(): Promise<Account | null> {
  if (!meetingsAvailable()) return null;
  await db();
  const chosen = await passwordAccountSetting();
  if (chosen) {
    // Only while it is still an admin account
    const a = await getAccount(chosen);
    if (a?.role === "admin") return a;
  }
  const admins = (await listAccounts()).filter((a) => a.role === "admin");
  return admins.length === 1 ? admins[0] : null;
}

// --- Data left under the old "admin" session (before 2026-12-05) ---
// Signing in with the admin password used to be a data-less session whose id
// was "admin": what was recorded then (meetings, usage, term packs …) is
// owned by "admin", which no account is, so merging accounts never moved it.
// The admin page offers to move it into the password account.
export interface AdminLeftovers {
  meetings: number;
  usageRows: number;
  termPacks: number;
  apiTokens: number;
  feedback: number;
}

export async function adminLeftovers(): Promise<AdminLeftovers> {
  if (!meetingsAvailable()) return { meetings: 0, usageRows: 0, termPacks: 0, apiTokens: 0, feedback: 0 };
  await db();
  const rows = await query<{ meetings: number; usage_rows: number; term_packs: number; api_tokens: number; feedback: number }>(
    `SELECT
       (SELECT count(*)::int FROM meetings WHERE owner_email = 'admin') AS meetings,
       (SELECT count(*)::int FROM usage_monthly WHERE email = 'admin') AS usage_rows,
       (SELECT count(*)::int FROM user_term_packs WHERE email = 'admin') AS term_packs,
       (SELECT count(*)::int FROM api_tokens WHERE email = 'admin') AS api_tokens,
       (SELECT count(*)::int FROM feedback WHERE email = 'admin') AS feedback`
  );
  const r = rows[0];
  return { meetings: r.meetings, usageRows: r.usage_rows, termPacks: r.term_packs, apiTokens: r.api_tokens, feedback: r.feedback };
}

// Usage still adding up in Redis (lib/usage.ts) is written first, so none of
// it lands under a merged-away account afterwards. Outside the merge's
// transaction (a flush inside it would wait for the transaction's locks).
async function flushUsageFirst(): Promise<void> {
  await (await import("@/lib/usage")).flushUsage();
}

// Moves everything "admin" owns into `into` (an admin account). Returns what
// was moved; running it again moves nothing.
export async function claimAdminData(into: string): Promise<AdminLeftovers> {
  await db();
  const a = await getAccount(into);
  if (a?.role !== "admin") throw new AccountError("not_found");
  const before = await adminLeftovers();
  await flushUsageFirst();
  await transaction(async (c) => {
    await c.query(`SELECT pg_advisory_xact_lock(hashtext('claim:admin'))`);
    await mergeInto(c, "admin", into);
  });
  console.log(`[accounts] moved the old admin session's data into an account (${before.meetings} meetings)`);
  return before;
}
