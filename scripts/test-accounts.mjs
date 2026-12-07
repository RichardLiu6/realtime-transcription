// Accounts (lib/accounts.ts): one account per person, several ways to sign in
// (email code, Lark through the platform), linking and merging, sharing by
// email, the usage endpoint for the ABL platform, the admin role, API tokens.
// Plain HTTP against a running server with its own (throwaway) database:
//
//   JWT_SECRET=… TRANSLATE_SSO_SECRET=… ADMIN_PASSWORD=… node scripts/test-accounts.mjs http://localhost:3002
//
// The server needs DATABASE_URL (an empty test database — this writes to it).
// Sign-in codes are not mailed: the test signs the code's challenge itself
// (it knows JWT_SECRET), the way /api/auth/send-code does.
import { createHmac } from "crypto";
import { SignJWT } from "jose";

const [base] = process.argv.slice(2);
const { JWT_SECRET, TRANSLATE_SSO_SECRET } = process.env;
if (!base || !JWT_SECRET || !TRANSLATE_SSO_SECRET) {
  console.error("usage: JWT_SECRET=… TRANSLATE_SSO_SECRET=… node scripts/test-accounts.mjs <baseUrl>");
  process.exit(2);
}
const enc = (s) => new TextEncoder().encode(s);

let failures = 0;
const expect = (cond, msg) => {
  console.log(`${cond ? "✓" : "✗"} ${msg}`);
  if (!cond) failures++;
};

// --- helpers ---
const cookieOf = (res, name) => {
  for (const c of res.headers.getSetCookie?.() ?? []) {
    const [kv] = c.split(";");
    const [k, ...v] = kv.split("=");
    if (k === name) return v.join("=");
  }
  return null;
};
async function call(path, { cookie, method = "GET", body, headers = {} } = {}) {
  const res = await fetch(base + path, {
    method,
    redirect: "manual",
    headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await res.clone().json();
  } catch {}
  return { res, json, status: res.status };
}
const otpHash = async (otp) => {
  const h = await crypto.subtle.digest("SHA-256", enc(otp + JWT_SECRET));
  return Array.from(new Uint8Array(h), (b) => b.toString(16).padStart(2, "0")).join("");
};
// What /api/auth/send-code hands the browser (signed with its own key)
const challenge = async (email, extra = {}) =>
  new SignJWT({ email, otpHash: await otpHash("123456"), ...extra })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(enc(`${JWT_SECRET}:otp-challenge`));

async function emailLogin(email) {
  const r = await call("/api/auth/verify-code", { method: "POST", body: { code: "123456", challengeToken: await challenge(email) } });
  const tok = cookieOf(r.res, "auth_token");
  return { ...r, cookie: tok ? `auth_token=${tok}` : null };
}

// 用 Lark 登录 as the platform would answer it
async function larkLogin({ unionId, name, email, cookie = "", link = false }) {
  const start = await call(`/api/auth/sso/start${link ? "?link=1" : ""}`, { cookie });
  const state = cookieOf(start.res, "sso_state");
  const linkCookie = cookieOf(start.res, "sso_link");
  const claims = { name, state, ...(email ? { email } : {}) };
  const ticket = await new SignJWT(claims)
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuer("abl-ai-core")
    .setAudience("abl-translate")
    .setSubject(unionId)
    .setJti(crypto.randomUUID())
    .setIssuedAt()
    .setExpirationTime("60s")
    .sign(enc(TRANSLATE_SSO_SECRET));
  const jar = [cookie, `sso_state=${state}`, linkCookie ? `sso_link=${linkCookie}` : ""].filter(Boolean).join("; ");
  const cb = await call(`/api/auth/sso/callback?ticket=${ticket}&state=${state}`, { cookie: jar });
  const tok = cookieOf(cb.res, "auth_token");
  return { location: cb.res.headers.get("location") ?? "", cookie: tok ? `auth_token=${tok}` : cookie };
}

const me = async (cookie) => (await call("/api/auth/me", { cookie })).json?.user ?? null;
const account = async (cookie) => (await call("/api/account", { cookie })).json?.account ?? null;
const adminCookie = `admin_token=${await new SignJWT({ isAdmin: true }).setProtectedHeader({ alg: "HS256" }).setExpirationTime("1h").sign(enc(JWT_SECRET))}`;

async function newMeeting(cookie, text) {
  const { json } = await call("/api/meetings", { cookie, method: "POST", body: { settings: {} } });
  await call(`/api/meetings/${json.id}/entries`, {
    cookie,
    method: "PUT",
    body: { entries: [{ id: "1", originalText: text, startMs: 0, speaker: "1", language: "zh" }], speakers: [], settings: {}, durationMs: 1000 },
  });
  return json.id;
}
const myMeetings = async (cookie) => (await call("/api/meetings", { cookie })).json?.meetings ?? [];

const run = Date.now().toString(36);
const A = `alice.${run}@example.com`;
const C = `carol.${run}@example.com`;

// 1. Email list and sign-in
{
  const add = await call("/api/admin/users", { cookie: adminCookie, method: "POST", body: { email: A.toUpperCase(), name: "Alice" } });
  expect(add.status === 200 && add.json.user.id === A, `admin adds an email: account id is the email (${add.json?.user?.id})`);
  const dup = await call("/api/admin/users", { cookie: adminCookie, method: "POST", body: { email: A } });
  expect(dup.status === 409, "adding it again: 409");
  const notListed = await call("/api/auth/send-code", { method: "POST", body: { email: `nobody.${run}@example.com` } });
  expect(notListed.status === 403, "send-code for an email not on the list: 403");
  const forged = await emailLogin(`nobody.${run}@example.com`);
  expect(forged.status === 403 && !forged.cookie, "verify-code for an email not on the list: refused");
  const a = await emailLogin(A);
  expect(a.status === 200 && !!a.cookie, "listed email signs in with its code");
  const u = await me(a.cookie);
  expect(u?.email === A && u?.name === "Alice" && u?.lark === false, `me: email, name (${JSON.stringify(u)})`);
  // The code's challenge can't be used as a login cookie (it was signed with
  // the login key before)
  const ch = await challenge(A);
  const asCookie = await call("/api/meetings", { cookie: `auth_token=${ch}` });
  expect(asCookie.status !== 200, `a code challenge is not a login cookie (${asCookie.status})`);
  globalThis.alice = a.cookie;
}
const aliceMeeting = await newMeeting(globalThis.alice, "Alice 的会议");

// 2. Lark sign-in without an email: a new account keyed by the Lark id
const X = await larkLogin({ unionId: `on_x_${run}`, name: "徐 Lark" });
{
  expect(new URL(X.location, base).pathname === "/", `Lark without email signs in (${X.location})`);
  const u = await me(X.cookie);
  expect(u?.lark === true && u?.email === "" && u?.name === "徐 Lark", `me: Lark account, no email, Lark's name (${JSON.stringify(u)})`);
  const again = await larkLogin({ unionId: `on_x_${run}`, name: "徐 Lark" });
  const ax = await account(X.cookie);
  const ax2 = await account(again.cookie);
  expect(!!ax && JSON.stringify(ax) === JSON.stringify(ax2), "signing in again: the same account");
  const notList = await call("/api/auth/send-code", { method: "POST", body: { email: `x.${run}@example.com` } });
  expect(notList.status === 403, "a Lark account's email isn't on the list by itself");
}

// 3. Lark with the email of a listed account: linked to it
{
  const L = await larkLogin({ unionId: `on_a_${run}`, name: "Alice Lark", email: A });
  const u = await me(L.cookie);
  expect(u?.email === A && u?.lark === true && u?.name === "Alice", `Lark with Alice's email lands in Alice's account (${JSON.stringify(u)})`);
  expect((await myMeetings(L.cookie)).some((m) => m.id === aliceMeeting), "…and sees Alice's meetings");
}

// 4. Linking an email (proved by its code) to the Lark account; sharing by email
{
  const send = await call("/api/auth/send-code", { method: "POST", body: { email: C, purpose: "link" } });
  // Signed out: refused
  expect(send.status === 401, `send-code to link while signed out: 401 (${send.status})`);
  const ch = await challenge(C, { linkTo: "someone-else" });
  const wrong = await call("/api/auth/verify-code", { cookie: X.cookie, method: "POST", body: { code: "123456", challengeToken: ch } });
  expect(wrong.status === 401, "a link challenge for another account: refused");
  const ax = await call("/api/account", { cookie: X.cookie });
  const xId = (await call("/api/auth/me", { cookie: X.cookie })).json.user; // no id exposed; get it from the cookie
  const xUid = JSON.parse(Buffer.from(X.cookie.split("=")[1].split(".")[1], "base64url")).uid;
  const ok = await call("/api/auth/verify-code", { cookie: X.cookie, method: "POST", body: { code: "123456", challengeToken: await challenge(C, { linkTo: xUid }) } });
  expect(ok.status === 200 && ok.json.merged === false, `email linked to the Lark account (${JSON.stringify(ok.json)})`);
  const acc = await account(X.cookie);
  expect(acc.logins.some((l) => l.kind === "email" && l.value === C) && acc.logins.some((l) => l.kind === "lark"), "account shows both ways to sign in");
  expect(!!ax.json && !!xId, "account page readable");
  // Alice shares her meeting with C → X sees it
  await call(`/api/meetings/${aliceMeeting}/shares`, { cookie: globalThis.alice, method: "POST", body: { email: C } });
  const xs = await myMeetings(X.cookie);
  const shared = xs.find((m) => m.id === aliceMeeting);
  expect(!!shared && shared.shared && shared.ownerName === "Alice", `shared with C: X (who has C) sees it, owner shown by name (${shared?.ownerName})`);
  expect((await call(`/api/meetings/${aliceMeeting}`, { cookie: X.cookie })).status === 200, "…and can open it");
  globalThis.xUid = xUid;
}

// 5. Merge: Bob had his own email account with a meeting; Bob's Lark account
//    links that email → one account with everything
{
  const B = `bob.${run}@example.com`;
  await call("/api/admin/users", { cookie: adminCookie, method: "POST", body: { email: B, name: "Bob" } });
  const bob = await emailLogin(B);
  const bobMeeting = await newMeeting(bob.cookie, "Bob 的会议");
  await call("/api/usage", { cookie: bob.cookie, method: "POST", body: { type: "stt", seconds: 120 } });
  const tok = await call("/api/tokens", { cookie: bob.cookie, method: "POST", body: { name: "script" } });
  const Y = await larkLogin({ unionId: `on_b_${run}`, name: "Bob Lark" });
  await call("/api/usage", { cookie: Y.cookie, method: "POST", body: { type: "stt", seconds: 60 } });
  const yUid = JSON.parse(Buffer.from(Y.cookie.split("=")[1].split(".")[1], "base64url")).uid;
  // Bob's email account has a cheaper model than the Lark one (default):
  // the merged account keeps the cheaper
  await call("/api/admin/users", { cookie: adminCookie, method: "PATCH", body: { id: B, model: "qwen/qwen3.7-flash" } });
  const link = await call("/api/auth/verify-code", { cookie: Y.cookie, method: "POST", body: { code: "123456", challengeToken: await challenge(B, { linkTo: yUid }) } });
  const mergeToken = link.json?.mergeToken;
  expect(link.status === 200 && !!mergeToken && link.json.merged === undefined, `email of another account: not merged yet, asks first (${JSON.stringify(link.json)})`);
  expect((await call("/api/admin/users", { cookie: adminCookie })).json.users.some((u) => u.id === B), "…Bob's email account is still there");
  const peek = await call(`/api/account/merge?token=${mergeToken}`, { cookie: Y.cookie });
  expect(
    peek.status === 200 && peek.json.summary.meetings === 1 && peek.json.summary.apiTokens === 1 && peek.json.summary.emails.includes(B),
    `the page shows what that account holds (${JSON.stringify(peek.json)})`
  );
  const other = await call(`/api/account/merge?token=${mergeToken}`, { cookie: X.cookie });
  expect(other.status === 404, "another account can't see it");
  const otherYes = await call("/api/account/merge", { cookie: X.cookie, method: "POST", body: { token: mergeToken } });
  expect(otherYes.status === 404, "…or merge with it");
  const cross = await call("/api/account/merge", { cookie: Y.cookie, method: "POST", body: { token: mergeToken }, headers: { Origin: "https://evil.example" } });
  expect(cross.status === 403, "another site's page can't confirm a merge");
  const yes = await call("/api/account/merge", { cookie: Y.cookie, method: "POST", body: { token: mergeToken } });
  expect(yes.status === 200 && yes.json.merged === true, `confirmed: Bob's old account merged (${JSON.stringify(yes.json)})`);
  const again = await call("/api/account/merge", { cookie: Y.cookie, method: "POST", body: { token: mergeToken } });
  expect(again.status === 404, "a merge token works once");
  expect((await myMeetings(Y.cookie)).some((m) => m.id === bobMeeting), "Bob's old meeting is in the Lark account");
  const users = (await call("/api/admin/users", { cookie: adminCookie })).json.users;
  const yRow = users.find((u) => u.id === yUid);
  expect(!users.some((u) => u.id === B) && yRow?.listed && yRow?.lark && yRow?.emails.includes(B), "admin: one row for Bob (Lark + email, on the list)");
  expect(yRow?.model === "qwen/qwen3.7-flash", `merged account keeps the cheaper model (${yRow?.model})`);
  const viaEmail = await emailLogin(B);
  expect(JSON.parse(Buffer.from(viaEmail.cookie.split("=")[1].split(".")[1], "base64url")).uid === yUid, "signing in with Bob's email code now opens the same account");
  const api = await call("/api/v1/meetings", { headers: { Authorization: `Bearer ${tok.json.token}` } });
  expect(api.status === 200 && api.json.meetings.some((m) => m.id === bobMeeting), "Bob's old API token still works, now for the merged account");
  // Usage for the platform: merged seconds (120 + 60), keyed by Lark id.
  // The server must run without SONIOX_API_KEY (next dev also reads
  // .env.local): with it, a month that has Soniox's own per-user figures
  // reports those instead, and these test users have none
  await new Promise((r) => setTimeout(r, 500)); // usage is written after the response
  const bad = await call("/api/platform/usage", { headers: { Authorization: "Bearer nope" } });
  expect(bad.status === 401, "platform usage with a wrong token: 401");
  const token = createHmac("sha256", TRANSLATE_SSO_SECRET).update("abl-translate-usage-v1").digest("base64url");
  const pu = await call("/api/platform/usage", { headers: { Authorization: `Bearer ${token}` } });
  const bobUsage = pu.json?.users?.find((u) => u.unionId === `on_b_${run}`);
  expect(pu.status === 200 && bobUsage?.sttMinutes === 3, `platform usage: Bob by Lark id, 3 minutes merged (${JSON.stringify(bobUsage)})`);
  expect(!pu.json.users.some((u) => !u.unionId), "only Lark-linked accounts, each with its union id");
  globalThis.bob = { cookie: viaEmail.cookie, uid: yUid };
}

// 6. Unlinking: not the last way in; a Lark account can't take a second Lark
{
  const one = await larkLogin({ unionId: `on_z_${run}`, name: "Zed" });
  const last = await call("/api/account", { cookie: one.cookie, method: "DELETE", body: { kind: "lark" } });
  expect(last.status === 409 && last.json.code === "last_login", "removing the only way in: refused");
  const second = await larkLogin({ unionId: `on_other_${run}`, name: "Other", cookie: one.cookie, link: true });
  expect(second.location.includes("error=lark_taken"), `linking a second Lark: refused (${second.location})`);
  const rm = await call("/api/account", { cookie: X.cookie, method: "DELETE", body: { kind: "email", value: C } });
  expect(rm.status === 200 && !(await account(X.cookie)).logins.some((l) => l.kind === "email"), "removing a linked email (another way in remains)");
  expect(!(await myMeetings(X.cookie)).some((m) => m.id === aliceMeeting), "…and the meeting shared with that email is no longer visible");
}

// 7. Linking Lark from the account page (email account → Lark)
{
  const D = `dora.${run}@example.com`;
  await call("/api/admin/users", { cookie: adminCookie, method: "POST", body: { email: D, name: "Dora" } });
  const d = await emailLogin(D);
  const linked = await larkLogin({ unionId: `on_d_${run}`, name: "Dora Lark", cookie: d.cookie, link: true });
  expect(linked.location.includes("linked=lark"), `Lark linked from the account page (${linked.location})`);
  const viaLark = await larkLogin({ unionId: `on_d_${run}`, name: "Dora Lark" });
  expect((await me(viaLark.cookie))?.email === D, "then Lark sign-in opens Dora's account");
}

// 7b. Linking a Lark that has an account of its own: asks, then merges
{
  const E = `erin.${run}@example.com`;
  await call("/api/admin/users", { cookie: adminCookie, method: "POST", body: { email: E, name: "Erin" } });
  const e = await emailLogin(E);
  const own = await larkLogin({ unionId: `on_e_${run}`, name: "Erin Lark" });
  const larkMeeting = await newMeeting(own.cookie, "Erin 用 Lark 录的会");
  const linked = await larkLogin({ unionId: `on_e_${run}`, name: "Erin Lark", cookie: e.cookie, link: true });
  const token = new URL(linked.location, base).searchParams.get("merge");
  expect(!!token, `Lark of another account: back to the account page to ask (${linked.location})`);
  const peek = await call(`/api/account/merge?token=${token}`, { cookie: e.cookie });
  expect(peek.json?.summary?.lark === true && peek.json.summary.meetings === 1, "…showing that account (Lark, 1 meeting)");
  const yes = await call("/api/account/merge", { cookie: e.cookie, method: "POST", body: { token } });
  expect(yes.json?.merged === true && (await myMeetings(e.cookie)).some((m) => m.id === larkMeeting), "confirmed: the Lark account's meeting is now Erin's");
}

// 8. Admin role on an account
{
  const no = await call("/api/admin/auth", { cookie: globalThis.bob.cookie, method: "POST", body: { useAccount: true } });
  expect(no.status === 403, "a non-admin account can't enter the admin page");
  await call("/api/admin/users", { cookie: adminCookie, method: "PATCH", body: { id: globalThis.bob.uid, role: "admin" } });
  const yes = await call("/api/admin/auth", { cookie: globalThis.bob.cookie, method: "POST", body: { useAccount: true } });
  expect(yes.status === 200 && !!cookieOf(yes.res, "admin_token"), "made admin: enters with their own account");
  const pw = await call("/api/admin/auth", { method: "POST", body: { password: "wrong" } });
  expect(pw.status === 401, "the admin password stays (wrong one refused)");
  const relog = await emailLogin(`bob.${run}@example.com`);
  expect((await me(relog.cookie))?.role === "admin", "the admin's session carries the role");
  // The admin password enters the owner's account: the only admin by default
  const uidOf = (r) => {
    const t = cookieOf(r.res, "auth_token");
    return t ? JSON.parse(Buffer.from(t.split(".")[1], "base64url")).uid ?? JSON.parse(Buffer.from(t.split(".")[1], "base64url")).email : null;
  };
  if (process.env.ADMIN_PASSWORD) {
    const admins = (await call("/api/admin/users", { cookie: adminCookie })).json.users.filter((u) => u.role === "admin");
    if (admins.length === 1) {
      const pwOk = await call("/api/admin/auth", { method: "POST", body: { password: process.env.ADMIN_PASSWORD } });
      expect(pwOk.status === 200 && uidOf(pwOk) === globalThis.bob.uid && !!cookieOf(pwOk.res, "admin_token"), "the admin password enters the only admin's own account");
    }
    const D = `dora.${run}@example.com`;
    await call("/api/admin/users", { cookie: adminCookie, method: "PATCH", body: { id: D, role: "admin" } });
    const notAdmin = await call("/api/admin/users", { cookie: adminCookie, method: "PATCH", body: { passwordAccount: `nobody-${run}` } });
    expect(notAdmin.status === 400, "the password account must be an admin account");
    await call("/api/admin/users", { cookie: adminCookie, method: "PATCH", body: { passwordAccount: D } });
    const list = await call("/api/admin/users", { cookie: adminCookie });
    expect(list.json.passwordAccount === D, "admin page: chosen password account");
    const pwDora = await call("/api/admin/auth", { method: "POST", body: { password: process.env.ADMIN_PASSWORD } });
    expect(uidOf(pwDora) === D, "…the password now enters that account");
    await call("/api/admin/users", { cookie: adminCookie, method: "PATCH", body: { id: D, role: "user" } });
  }
  await call("/api/admin/users", { cookie: adminCookie, method: "PATCH", body: { id: globalThis.bob.uid, role: "user" } });
  const gone = await call("/api/admin/auth", { cookie: relog.cookie, method: "POST", body: { useAccount: true } });
  expect(gone.status === 403, "role taken away: no longer enters (checked against the database)");
}

// 8b. Data the old data-less "admin" session recorded (before 2026-12-05)
// goes to an admin account from the admin page
{
  const oldAdmin = `auth_token=${await new SignJWT({ email: "admin", name: "admin", role: "admin" }).setProtectedHeader({ alg: "HS256" }).setExpirationTime("1h").sign(enc(JWT_SECRET))}`;
  const left = await newMeeting(oldAdmin, "录于旧管理员会话");
  const before = (await call("/api/admin/users", { cookie: adminCookie })).json?.adminLeftovers;
  expect(before?.meetings >= 1, "admin page: counts what the old admin session left");
  const notAdmin = await call("/api/admin/users", { cookie: adminCookie, method: "PATCH", body: { claimAdminData: globalThis.bob.uid } });
  expect(notAdmin.status === 400, "…only to an admin account");
  const noCookie = await call("/api/admin/users", { method: "PATCH", body: { claimAdminData: globalThis.bob.uid } });
  expect(noCookie.status !== 200, "…and only from the admin page");
  await call("/api/admin/users", { cookie: adminCookie, method: "PATCH", body: { id: globalThis.bob.uid, role: "admin" } });
  const modelBefore = (await call("/api/admin/users", { cookie: adminCookie })).json.users.find((u) => u.id === globalThis.bob.uid)?.model;
  const claim = await call("/api/admin/users", { cookie: adminCookie, method: "PATCH", body: { claimAdminData: globalThis.bob.uid } });
  expect(claim.status === 200 && claim.json?.moved?.meetings === before.meetings, "claimed: reports what moved");
  const bobNow = await emailLogin(`bob.${run}@example.com`);
  expect((await myMeetings(bobNow.cookie)).some((m) => m.id === left), "…the meeting is now the account's");
  const after = await call("/api/admin/users", { cookie: adminCookie });
  expect(after.json?.adminLeftovers?.meetings === 0, "…nothing left under admin");
  expect(after.json.users.find((u) => u.id === globalThis.bob.uid)?.model === modelBefore, "…the account's model unchanged");
  const again = await call("/api/admin/users", { cookie: adminCookie, method: "PATCH", body: { claimAdminData: globalThis.bob.uid } });
  expect(again.status === 200 && again.json?.moved?.meetings === 0, "claiming again moves nothing");
  await call("/api/admin/users", { cookie: adminCookie, method: "PATCH", body: { id: globalThis.bob.uid, role: "user" } });
}

// 9. Taking an email off the list
{
  await call("/api/admin/users", { cookie: adminCookie, method: "DELETE", body: { id: A } });
  const a = await emailLogin(A);
  expect(a.status === 403, "off the list: the email code no longer signs in");
  const lark = await larkLogin({ unionId: `on_a_${run}`, name: "Alice Lark" });
  expect((await me(lark.cookie))?.email === A, "…Lark still does (the platform decides that)");
  await call("/api/admin/users", { cookie: adminCookie, method: "POST", body: { email: A, name: "Alice" } });
  expect((await emailLogin(A)).status === 200, "back on the list: signs in again, same account");
}

console.log(failures ? `${failures} failed` : "all passed");
process.exit(failures ? 1 : 0);
