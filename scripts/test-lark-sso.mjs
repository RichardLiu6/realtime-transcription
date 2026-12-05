// Checks 用 Lark 登录 (lib/larkSso.ts, /api/auth/sso/*) on a running server
// started with TRANSLATE_SSO_SECRET, with the platform (ai.americanbestlife.com)
// mocked in the browser: it signs a ticket the way abl-ai-core's
// gateway/sso.ts does and redirects back. Then the attacks: replayed ticket,
// another browser's state, wrong audience / issuer / secret, expired ticket.
// A ticket without an email signs in too (the account is keyed by the Lark id).
//
//   TRANSLATE_SSO_SECRET=<the server's> node scripts/test-lark-sso.mjs <baseUrl>
import { createRequire } from "module";
import { SignJWT } from "jose";

const require = createRequire(import.meta.url);
let pw;
try {
  pw = require("playwright");
} catch {
  pw = require("/opt/node22/lib/node_modules/playwright");
}
const { chromium } = pw;

const [base] = process.argv.slice(2);
const SECRET = process.env.TRANSLATE_SSO_SECRET;
if (!base || !SECRET) {
  console.error("usage: TRANSLATE_SSO_SECRET=… node scripts/test-lark-sso.mjs <baseUrl>");
  process.exit(2);
}
// The platform the server redirects to (its ABL_PLATFORM_URL)
const PLATFORM = (process.env.ABL_PLATFORM_URL || "https://ai.americanbestlife.com").replace(/\/+$/, "");

let failures = 0;
const expect = (cond, msg) => {
  console.log(`${cond ? "✓" : "✗"} ${msg}`);
  if (!cond) failures++;
};

// What the platform signs (abl-ai-core packages/core/src/gateway/sso.ts)
async function ticket(state, over = {}) {
  const claims = { email: "Staff.Member@AmericanBestLife.com", name: "Staff Member", state, ...over.claims };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuer(over.iss ?? "abl-ai-core")
    .setAudience(over.aud ?? "abl-translate")
    .setSubject(over.sub ?? "on_union_123")
    .setJti(over.jti ?? crypto.randomUUID())
    .setIssuedAt(over.iat ?? Math.floor(Date.now() / 1000))
    .setExpirationTime(over.exp ?? Math.floor(Date.now() / 1000) + 60)
    .sign(new TextEncoder().encode(over.secret ?? SECRET));
}

// A browser whose platform answers with `make(state)`; returns the last
// ticket URL it was sent back to
async function session(browser, make) {
  const context = await browser.newContext({ locale: "zh-CN" });
  await context.addInitScript(() => localStorage.setItem("uiLocale", '"zh"'));
  const page = await context.newPage();
  const seen = { returnUrl: null, callback: null };
  // Playwright doesn't intercept the hop a redirect leads to, so the real
  // /start answer is fetched (its state cookie and its redirect to the
  // platform kept), and the platform's part is played right there: a page
  // that moves on to the callback with a ticket — the same top-level GET for
  // cookies as the platform's 303
  await page.route("**/api/auth/sso/start", async (route) => {
    const res = await route.fetch({ maxRedirects: 0 });
    const target = new URL(res.headers()["location"]);
    if (target.origin !== PLATFORM || target.pathname !== "/api/sso/translate") {
      return route.fulfill({ response: res });
    }
    const ret = target.searchParams.get("return");
    const state = target.searchParams.get("state");
    seen.returnUrl = ret;
    const back = new URL(ret);
    back.searchParams.set("ticket", await make(state));
    back.searchParams.set("state", state);
    seen.callback = back.toString();
    await route.fulfill({
      status: 200,
      headers: { "content-type": "text/html", "set-cookie": res.headers()["set-cookie"] ?? "" },
      body: `<script>location.replace(${JSON.stringify(back.toString())})</script>`,
    });
  });
  return { context, page, seen };
}

const signIn = async (page) => {
  await page.goto(base + "/login");
  const lark = page.getByRole("button", { name: /用 Lark 登录/ });
  await lark.waitFor({ timeout: 15000 });
  // The callback is a redirect hop, never a committed URL: wait for where it
  // leads — the app, or /login?sso=<reason>
  await Promise.all([
    page.waitForURL((u) => u.pathname === "/" || u.searchParams.has("sso"), { timeout: 20000 }),
    lark.click(),
  ]);
  await page.waitForLoadState("domcontentloaded");
};
const me = (page) => page.evaluate(() => fetch("/api/auth/me").then((r) => (r.ok ? r.json() : null)));
const ssoParam = (page) => new URL(page.url()).searchParams.get("sso");

const browser = await chromium.launch();

// 1. The happy path
{
  const { context, page, seen } = await session(browser, (state) => ticket(state));
  await page.goto(base + "/login");
  await page.getByRole("button", { name: /用 Lark 登录/ }).waitFor({ timeout: 15000 }).catch(() => {});
  expect(await page.getByRole("button", { name: /用 Lark 登录/ }).isVisible(), "login: Lark button shown when the secret is set");
  await signIn(page);
  expect(new URL(page.url()).pathname === "/", `signed in, landed on / (${page.url()})`);
  expect(seen.returnUrl === `${base}/api/auth/sso/callback`, `platform asked to return to this site's callback (${seen.returnUrl})`);
  const who = await me(page);
  expect(who?.user?.email === "staff.member@americanbestlife.com", `session is the ticket's email, lower-cased (${who?.user?.email})`);
  const cookies = await context.cookies(base);
  const auth = cookies.find((c) => c.name === "auth_token");
  const days = auth ? (auth.expires - Date.now() / 1000) / 86400 : 0;
  expect(auth?.httpOnly && days > 6.9 && days < 7.1, `auth_token httpOnly, 7 days (${days.toFixed(2)})`);
  expect(!cookies.some((c) => c.name === "sso_state" && c.value), "state cookie cleared");

  // Back to the platform: ← ABL AI Core in the bar, and the account page says
  // the account is managed there (workbench-ia-rebrand-spec §6)
  const back = page.locator("[data-aicore-link]:visible").first();
  await back.waitFor({ timeout: 15000 }).catch(() => {});
  expect((await back.getAttribute("href").catch(() => null)) === PLATFORM && (await back.getAttribute("target")) === "_blank", `← ABL AI Core links to the platform in a new tab (${await back.getAttribute("href").catch(() => null)})`);
  await page.goto(base + "/settings/account");
  const managed = page.locator("[data-aicore-managed]");
  await managed.waitFor({ timeout: 15000 }).catch(() => {});
  expect((await managed.textContent().catch(() => ""))?.includes("账号由 ABL AI Core 管理"), "account page: 账号由 ABL AI Core 管理");
  expect((await page.locator("[data-aicore-account-link]").getAttribute("href").catch(() => null)) === `${PLATFORM}/account`, "account page links to the platform's /account");

  // 2. The same ticket again (a leaked URL): refused
  const replay = await context.newPage();
  await context.clearCookies();
  await replay.goto(seen.callback);
  expect(ssoParam(replay) === "expired", `replayed ticket refused (sso=${ssoParam(replay)})`);
  expect((await me(replay)) === null, "replay: not signed in");
  await context.close();
}

// 3. A ticket for someone else's sign-in (state from another browser)
{
  const { context, page } = await session(browser, () => ticket("someone-elses-state"));
  await signIn(page);
  expect(ssoParam(page) === "expired" || ssoParam(page) === "invalid", `ticket with another state refused (sso=${ssoParam(page)})`);
  expect((await me(page)) === null, "other state: not signed in");
  await context.close();
}

// 4. Forged / misdirected tickets
const bad = [
  ["wrong audience", { aud: "some-other-app" }],
  ["wrong issuer", { iss: "someone" }],
  ["wrong secret", { secret: "x".repeat(64) }],
  ["expired", { iat: Math.floor(Date.now() / 1000) - 600, exp: Math.floor(Date.now() / 1000) - 300 }],
];
for (const [label, over] of bad) {
  const { context, page } = await session(browser, (state) => ticket(state, over));
  await signIn(page);
  expect(ssoParam(page) === "invalid" && (await me(page)) === null, `${label}: refused, not signed in (sso=${ssoParam(page)})`);
  if (label === "wrong audience") expect(await page.getByText("登录验证没通过").isVisible(), "the reason is shown on the login page");
  await context.close();
}

// 4b. No email in the ticket: signs in, keyed by the Lark id
{
  const { context, page } = await session(browser, (state) => ticket(state, { sub: `on_noemail_${Date.now()}`, claims: { email: undefined } }));
  await signIn(page);
  const who = await me(page);
  expect(new URL(page.url()).pathname === "/" && who?.user?.lark === true && who?.user?.email === "", `no email: signed in by Lark id (${JSON.stringify(who?.user)})`);
  await context.close();
}

// 5. Callback without having started (no state cookie)
{
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${base}/api/auth/sso/callback?ticket=${await ticket("s")}&state=s`);
  expect(ssoParam(page) === "expired" && (await me(page)) === null, "callback without a start: refused");
  await context.close();
}

await browser.close();
console.log(failures ? `${failures} failed` : "all passed");
process.exit(failures ? 1 : 0);
