// Checks the connection check page (/diagnose) on a running build with every
// outside service mocked: a healthy network, then a bad one (Lark blocked,
// the platform slow, the server slow, Soniox silent, translation failing),
// sending the result to the admin, the phone layout, signed out (no login:
// translation skipped, Soniox reachability only) and the login page's
// "can't reach the server" path.
//
//   JWT_SECRET=<the server's> node scripts/test-diagnose.mjs <baseUrl> [screenshotDir]
import { createRequire } from "module";
import { SignJWT } from "jose";

const require = createRequire(import.meta.url);
let pw;
try {
  pw = require("playwright");
} catch {
  pw = require("/opt/node22/lib/node_modules/playwright");
}
const { chromium, devices } = pw;

const [base, shots] = process.argv.slice(2);
if (!base) {
  console.error("usage: node scripts/test-diagnose.mjs <baseUrl> [screenshotDir]");
  process.exit(2);
}
const secret = new TextEncoder().encode(process.env.JWT_SECRET || "testsecret");
const sign = (claims) => new SignJWT(claims).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("1h").sign(secret);
const userToken = await sign({ email: "tester@example.com", name: "Tester", role: "user" });
const guestToken = await sign({ email: "guest", name: "Guest", role: "guest" });

let failures = 0;
const expect = (cond, msg) => {
  console.log(`${cond ? "✓" : "✗"} ${msg}`);
  if (!cond) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function setup(browser, { bad = false, phone = false, token = userToken } = {}) {
  const context = await browser.newContext({
    ...(phone ? devices["iPhone 13"] : { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 }),
    locale: "zh-CN",
  });
  if (token) await context.addCookies([{ name: "auth_token", value: token, url: base }]);
  await context.addInitScript(() => localStorage.setItem("uiLocale", '"zh"'));
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
  const page = await context.newPage();
  page.on("pageerror", (e) => console.error("page error:", e.message));
  const sent = [];
  const soniox = { start: null, frames: 0, ended: false };

  let pings = 0;
  if (bad) {
    // Our server: three of five round trips take a second
    await page.route("**/api/ping**", async (r) => {
      if (pings++ % 2 === 0) await sleep(1000);
      await r.continue();
    });
  }
  await page.route("**/api/soniox-token", (r) => r.fulfill({ json: { api_key: "test-key" } }));
  await page.route("**/api/translate", async (r) => {
    await sleep(400);
    if (bad) return r.fulfill({ status: 502, json: { error: "翻译服务暂时不可用" } });
    await r.fulfill({ json: { translatedText: "Hello everyone, let's start the meeting now.", model: "bytedance-seed/seed-2.0-mini", latencyMs: 350 } });
  });
  await page.route("https://accounts.larksuite.com/**", (r) => (bad ? r.abort("connectionrefused") : r.fulfill({ status: 200, body: "lark" })));
  let platformHits = 0;
  await page.route("https://ai.americanbestlife.com/**", async (r) => {
    // Bad: slow every time. Healthy: a cold start (first answer 3.5 s), then
    // fast — must still read ok, the faster try counts
    if (bad || platformHits++ === 0) await sleep(3500);
    await r.fulfill({ status: 200, body: "platform" });
  });
  await page.route("**/api/feedback", async (r) => {
    sent.push(r.request().postDataJSON());
    await r.fulfill({ json: { ok: true } });
  });
  await page.routeWebSocket(/soniox\.com/, (ws) => {
    ws.onMessage((m) => {
      if (typeof m === "string") {
        soniox.start = JSON.parse(m);
        // No key (signed out): Soniox refuses and closes, as it really does
        if (!soniox.start.api_key) {
          ws.send(JSON.stringify({ tokens: [], error_code: 401, error_type: "unauthenticated", error_message: "Missing API key." }));
          ws.close();
        }
        return;
      }
      if (m.length === 0) {
        soniox.ended = true;
        if (!bad) {
          ws.send(JSON.stringify({ tokens: [], finished: true }));
          ws.close();
        }
        return;
      }
      soniox.frames++;
      // A healthy engine answers as it processes audio; the bad one is silent
      if (!bad && soniox.frames % 5 === 0) ws.send(JSON.stringify({ tokens: [], total_audio_proc_ms: soniox.frames * 100 }));
    });
  });
  return { context, page, sent, soniox };
}

async function runCheck(page) {
  await page.goto(base + "/diagnose");
  await page.locator("[data-diagnose-start]").click();
  await page.locator("[data-diagnose-verdict]").waitFor({ timeout: 60000 });
}

const status = (page, id) => page.locator(`[data-check="${id}"]`).getAttribute("data-status");

const browser = await chromium.launch();

// 1. Healthy network
{
  const { context, page, sent, soniox } = await setup(browser);
  await runCheck(page);
  expect((await page.locator("[data-diagnose-verdict]").getAttribute("data-diagnose-verdict")) === "good", "healthy: verdict good");
  for (const id of ["server", "soniox", "translate", "lark", "platform"]) expect((await status(page, id)) === "ok", `healthy: ${id} ok`);
  expect(/\d+ \/ \d+/.test(await page.locator('[data-check="platform"]').innerText()), "platform: cold start ignored, both tries shown");
  expect(soniox.start?.model === "stt-rt-v6" && soniox.start?.api_key === "test-key", "soniox: real start message with the temporary key");
  expect(soniox.frames === 30 && soniox.ended, `soniox: 3 s of silence (${soniox.frames} frames) then end of audio`);
  expect(/seed-2\.0-mini/.test(await page.locator('[data-check="translate"]').innerText()), "translate: model shown");
  if (shots) await page.screenshot({ path: `${shots}/healthy-desktop.png`, fullPage: true });
  await page.locator("[data-diagnose-copy]").click();
  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text.includes("✓ 语音识别") && text.includes("Mozilla"), "copy: text report with checks and user agent");
  await page.locator("[data-diagnose-send]").click();
  await page.getByText("已发送，谢谢").waitFor();
  const body = sent[0];
  expect(body?.topic === "diagnose" && body.context?.verdict === "ok" && body.context?.soniox?.s === "ok", "send: feedback topic diagnose with structured context");
  expect(JSON.stringify(body.context).length < 4096, `send: context fits 4 KB (${JSON.stringify(body.context).length} bytes)`);
  await context.close();
}

// 2. Bad network
{
  const { context, page, sent } = await setup(browser, { bad: true });
  await runCheck(page);
  expect((await page.locator("[data-diagnose-verdict]").getAttribute("data-diagnose-verdict")) === "bad", "bad: verdict bad");
  expect((await status(page, "server")) === "slow", "bad: server slow");
  expect((await status(page, "soniox")) === "fail", "bad: silent soniox fails");
  expect((await status(page, "translate")) === "fail", "bad: translation fails");
  expect((await status(page, "lark")) === "fail", "bad: blocked lark fails");
  expect((await status(page, "platform")) === "slow", "bad: slow platform reads slow");
  const verdict = await page.locator("[data-diagnose-verdict]").innerText();
  expect(verdict.includes("无法录音") && verdict.includes("飞书登录"), "bad: verdict names recording and Lark sign-in");
  if (shots) await page.screenshot({ path: `${shots}/bad-desktop.png`, fullPage: true });
  await page.locator("[data-diagnose-send]").click();
  await page.getByText("已发送，谢谢").waitFor();
  expect(sent[0]?.context?.verdict === "stt,translate,slow,login", `bad: sent verdict ${sent[0]?.context?.verdict}`);
  await context.close();
}

// 3. Phone, meeting-code guest
{
  const { context, page } = await setup(browser, { phone: true, token: guestToken });
  await runCheck(page);
  expect((await page.locator("[data-diagnose-verdict]").getAttribute("data-diagnose-verdict")) === "good", "guest on phone: page works");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(!overflow, "phone: no sideways scroll");
  if (shots) await page.screenshot({ path: `${shots}/healthy-phone.png`, fullPage: true });
  await context.close();
}

// 4. Not signed in: the page still works (someone whose code never arrives)
{
  const { context, page, sent, soniox } = await setup(browser, { token: null });
  let tokenAsked = false;
  page.on("request", (r) => r.url().includes("/api/soniox-token") && (tokenAsked = true));
  await runCheck(page);
  expect(page.url().endsWith("/diagnose"), "signed out: no redirect to /login");
  expect(await page.locator("[data-diagnose-signed-out]").isVisible(), "signed out: note shown");
  expect((await status(page, "translate")) === "skip", "signed out: translation skipped");
  expect((await status(page, "soniox")) === "ok" && soniox.start?.api_key === "" && !tokenAsked, "signed out: soniox reachability, no key requested");
  expect((await status(page, "server")) === "ok", "signed out: server ok");
  expect((await page.locator("[data-diagnose-verdict]").getAttribute("data-diagnose-verdict")) === "good", "signed out: verdict good");
  expect((await page.getByRole("link", { name: "返回登录" }).getAttribute("href")) === "/login", "signed out: back link goes to /login");
  if (shots) await page.screenshot({ path: `${shots}/signed-out.png`, fullPage: true });
  await page.locator("[data-diagnose-send]").click();
  await page.getByText("已发送，谢谢").waitFor();
  expect(sent[0]?.context?.signedIn === false && sent[0]?.context?.translate?.s === "skip", "signed out: result sent, marked signed out");
  await context.close();
}

// 5. The real routes, signed out: ping public, feedback only for diagnose
{
  const ping = await fetch(base + "/api/ping");
  expect(ping.status === 200, `signed out: /api/ping ${ping.status}`);
  const general = await fetch(base + "/api/feedback", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ topic: "general", message: "x" }),
    redirect: "manual",
  });
  expect(general.status === 403 || general.status === 503, `signed out: general feedback refused (${general.status})`);
  const home = await fetch(base + "/", { redirect: "manual" });
  expect(home.status >= 300 && home.status < 400, `signed out: the app itself still redirects (${home.status})`);
}

// 6. Login page: no answer from our server → plain message + link to the check
{
  const context = await browser.newContext({ locale: "zh-CN" });
  await context.addInitScript(() => localStorage.setItem("uiLocale", '"zh"'));
  const page = await context.newPage();
  await page.route("**/api/auth/send-code", (r) => r.abort("connectionrefused"));
  await page.goto(base + "/login");
  expect((await page.locator("[data-login-diagnose]").count()) === 0, "login: no check link before trouble");
  await page.getByPlaceholder("your@email.com").fill("someone@example.com");
  await page.getByRole("button", { name: "发送验证码" }).click();
  await page.locator("[data-login-error]").waitFor();
  expect((await page.locator("[data-login-error]").innerText()).includes("连不上服务器"), "login: refused connection says the server can't be reached");
  expect((await page.locator("[data-login-diagnose]").getAttribute("href")) === "/diagnose", "login: check link shown");
  if (shots) await page.screenshot({ path: `${shots}/login-unreachable.png` });
  // A server that never answers: given up after 15 s, not a spinner forever
  await page.unroute("**/api/auth/send-code");
  await page.route("**/api/auth/send-code", () => {});
  await page.getByRole("button", { name: "发送验证码" }).click();
  await page.waitForTimeout(500);
  expect((await page.locator("[data-login-error]").count()) === 0, "login: error cleared while sending");
  await page.locator("[data-login-retrying]").waitFor({ timeout: 12000 });
  expect(true, "login: 'trying again' shown after the first try times out");
  await page.locator("[data-login-error]").waitFor({ timeout: 35000 });
  expect((await page.locator("[data-login-error]").innerText()).includes("连不上服务器"), "login: hanging server: 3 tries of 8 s, then the same message");
  // One dropped connection, then through: the user just gets the code
  // field, with a note that only the latest email's code works
  await page.unroute("**/api/auth/send-code");
  let sendTries = 0;
  await page.route("**/api/auth/send-code", (r) => (++sendTries === 1 ? r.abort("connectionreset") : r.fulfill({ json: { challengeToken: "x" } })));
  await page.getByRole("button", { name: "发送验证码" }).click();
  await page.getByPlaceholder(/验证码/).waitFor();
  expect(sendTries === 2, `login: dropped send-code retried (${sendTries} tries)`);
  expect((await page.locator("[data-login-error]").count()) === 0, "login: no error after a successful retry");
  expect(await page.locator("[data-login-multi-send]").isVisible(), "login: 'use the latest email' note after a resend");
  expect(await page.locator("[data-login-diagnose]").isVisible(), "login: check link under the code field");
  // An HTTP error is an answer: never retried
  let verifyTries = 0;
  await page.route("**/api/auth/verify-code", (r) => (verifyTries++, r.fulfill({ status: 400, json: { code: "code_wrong" } })));
  await page.getByPlaceholder(/验证码/).fill("123456");
  await page.getByRole("button", { name: /登录/ }).click();
  await page.locator("[data-login-error]").waitFor();
  expect(verifyTries === 1, `login: HTTP error answered once, not retried (${verifyTries})`);
  await context.close();
}

await browser.close();
console.log(failures ? `${failures} failed` : "all passed");
process.exit(failures ? 1 : 0);
