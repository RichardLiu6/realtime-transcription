// 用 Lark 登录 from the mobile app (lib/native/larkSignIn.ts, lib/larkSso.ts):
// /start?app=<challenge> in the system browser → the callback hands back a
// one-time code (no login cookie there) → the app's page trades code +
// verifier at /api/auth/sso/handoff. Also: wrong verifier, reused code, a
// failed ticket going back to the app, adding Lark from the account page.
// Plain HTTP against a running server with its own (throwaway) database:
//
//   JWT_SECRET=… TRANSLATE_SSO_SECRET=… node scripts/test-app-sso.mjs http://localhost:3002
import { SignJWT } from "jose";

const [base] = process.argv.slice(2);
const { JWT_SECRET, TRANSLATE_SSO_SECRET } = process.env;
if (!base || !JWT_SECRET || !TRANSLATE_SSO_SECRET) {
  console.error("usage: JWT_SECRET=… TRANSLATE_SSO_SECRET=… node scripts/test-app-sso.mjs <baseUrl>");
  process.exit(2);
}
const enc = (s) => new TextEncoder().encode(s);
// Lark ids unique to this run (a test database may hold earlier runs)
const run = Date.now().toString(36);
let failures = 0;
const expect = (cond, msg) => {
  console.log(`${cond ? "✓" : "✗"} ${msg}`);
  if (!cond) failures++;
};

const cookieOf = (res, name) => {
  for (const c of res.headers.getSetCookie?.() ?? []) {
    const [kv] = c.split(";");
    const [k, ...v] = kv.split("=");
    if (k === name) return v.join("=");
  }
  return null;
};
async function call(path, { cookie, method = "GET", body } = {}) {
  const res = await fetch(base + path, {
    method,
    redirect: "manual",
    headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { res, status: res.status, text, json };
}
const b64url = (buf) => Buffer.from(buf).toString("base64url");
async function pair() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(await crypto.subtle.digest("SHA-256", enc(verifier)));
  return { verifier, challenge };
}
const ticketFor = (state, unionId, over = {}) =>
  new SignJWT({ name: "App Staff", state, ...over })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuer("abl-ai-core")
    .setAudience("abl-translate")
    .setSubject(unionId)
    .setJti(crypto.randomUUID())
    .setIssuedAt()
    .setExpirationTime("60s")
    .sign(enc(over.secret ?? TRANSLATE_SSO_SECRET));

// The system browser's part: start, the platform's ticket, the callback
async function browser({ challenge, unionId, link = false, badTicket = false }) {
  const start = await call(`/api/auth/sso/start?app=${challenge}${link ? "&link=1" : ""}`);
  const state = cookieOf(start.res, "sso_state");
  const jar = ["sso_state", "sso_link", "sso_app"]
    .map((n) => [n, cookieOf(start.res, n)])
    .filter(([, v]) => v)
    .map(([n, v]) => `${n}=${v}`)
    .join("; ");
  const t = await ticketFor(state, unionId, badTicket ? { secret: "x".repeat(40) } : {});
  const cb = await call(`/api/auth/sso/callback?ticket=${t}&state=${state}`, { cookie: jar });
  const m = cb.text.match(/abltranslate:\/\/sso\?([^"&]*(?:&amp;[^"]*)?)/);
  const params = new URLSearchParams(m ? m[1].replace(/&amp;/g, "&") : "");
  return { cb, params, appCookie: cookieOf(start.res, "sso_app") };
}

// 1. Sign in
{
  const { verifier, challenge } = await pair();
  const { cb, params, appCookie } = await browser({ challenge, unionId: `on_app_1_${run}` });
  expect(appCookie === challenge, "start keeps the app's challenge for the callback");
  expect(cb.status === 200 && params.get("code")?.length === 43, "callback answers a page back to abltranslate://sso with a code");
  expect(!cookieOf(cb.res, "auth_token"), "no login cookie in the system browser");
  const code = params.get("code");
  const wrong = await call("/api/auth/sso/handoff", { method: "POST", body: { code, verifier: (await pair()).verifier } });
  expect(wrong.status === 400 && wrong.json?.redirect === "/login?sso=invalid", "a code with the wrong secret is refused");
  const again = await call("/api/auth/sso/handoff", { method: "POST", body: { code, verifier } });
  expect(again.json?.redirect === "/login?sso=expired", "…and is spent (caught codes can't be retried)");

  const p2 = await pair();
  const b2 = await browser({ challenge: p2.challenge, unionId: `on_app_1_${run}` });
  const ok = await call("/api/auth/sso/handoff", { method: "POST", body: { code: b2.params.get("code"), verifier: p2.verifier } });
  const tok = cookieOf(ok.res, "auth_token");
  expect(ok.status === 200 && ok.json?.redirect === "/" && !!tok, "code + secret → login cookie in the app, on to /");
  const me = await call("/api/auth/me", { cookie: `auth_token=${tok}` });
  expect(me.json?.user?.name === "App Staff", "signed in as the Lark account");
  const reuse = await call("/api/auth/sso/handoff", { method: "POST", body: { code: b2.params.get("code"), verifier: p2.verifier } });
  expect(reuse.status === 400 && !cookieOf(reuse.res, "auth_token"), "a used code doesn't work twice");
}

// 1b. Only this site's own page may trade a code
{
  const { verifier, challenge } = await pair();
  const { params } = await browser({ challenge, unionId: `on_app_x_${run}` });
  const body = JSON.stringify({ code: params.get("code"), verifier });
  const cross = await fetch(`${base}/api/auth/sso/handoff`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
    body,
  });
  expect(cross.status === 403, "another site's page can't trade a code");
  const plain = await fetch(`${base}/api/auth/sso/handoff`, { method: "POST", headers: { "Content-Type": "text/plain" }, body });
  expect(plain.status === 403, "a form-style (text/plain) post is refused");
}

// 2. A failed ticket goes back to the app with the reason
{
  const { challenge } = await pair();
  const { cb, params } = await browser({ challenge, unionId: `on_app_2_${run}`, badTicket: true });
  expect(cb.status === 200 && params.get("error") === "invalid" && !params.get("code"), "bad ticket → back to the app with error=invalid");
}

// 3. Without (or with a malformed) challenge it is the web flow, as before
{
  const start = await call("/api/auth/sso/start?app=short");
  expect(!cookieOf(start.res, "sso_app"), "a malformed challenge is ignored");
  const state = cookieOf(start.res, "sso_state");
  const cb = await call(`/api/auth/sso/callback?ticket=${await ticketFor(state, `on_web_1_${run}`)}&state=${state}`, {
    cookie: `sso_state=${state}`,
  });
  expect(cb.status === 303 && cb.res.headers.get("location")?.endsWith("/") && !!cookieOf(cb.res, "auth_token"), "web flow still signs in directly");
}

// 4. Adding Lark from the account page in the app: the handoff uses the
//    app's own login (the system browser has none)
{
  const adminCookie = `admin_token=${await new SignJWT({ isAdmin: true }).setProtectedHeader({ alg: "HS256" }).setExpirationTime("1h").sign(enc(JWT_SECRET))}`;
  const email = `app-${Date.now()}@example.com`;
  await call("/api/admin/users", { method: "POST", cookie: adminCookie, body: { email, name: "Email Person" } });
  const otpHash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", enc("123456" + JWT_SECRET))), (b) =>
    b.toString(16).padStart(2, "0")
  ).join("");
  const challengeToken = await new SignJWT({ email, otpHash, jti: crypto.randomUUID() })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(enc(`${JWT_SECRET}:otp-challenge`));
  const login = await call("/api/auth/verify-code", { method: "POST", body: { code: "123456", challengeToken } });
  const cookie = `auth_token=${cookieOf(login.res, "auth_token")}`;
  expect(login.status === 200, "email user signed in");

  const p = await pair();
  const b = await browser({ challenge: p.challenge, unionId: `on_app_link_${run}`, link: true });
  const noLogin = await call("/api/auth/sso/handoff", { method: "POST", body: { code: b.params.get("code"), verifier: p.verifier } });
  expect(noLogin.json?.redirect === "/settings/account?error=signed_out", "linking without the app's login is refused");

  const p2 = await pair();
  const b2 = await browser({ challenge: p2.challenge, unionId: `on_app_link_${run}`, link: true });
  const linked = await call("/api/auth/sso/handoff", { method: "POST", cookie, body: { code: b2.params.get("code"), verifier: p2.verifier } });
  expect(linked.json?.redirect === "/settings/account?linked=lark", "Lark added to the account signed in in the app");
  const acct = await call("/api/account", { cookie });
  expect(acct.json?.account?.logins?.some((l) => l.kind === "lark"), "the account lists a Lark login (its id is not shown)");
}

console.log(failures ? `${failures} failed` : "all passed");
process.exit(failures ? 1 : 0);
