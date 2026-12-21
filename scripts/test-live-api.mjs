// Reading a meeting while it is recorded (API + CLI): the recording page's
// heartbeat makes it live, /api/v1/meetings/live lists it, ?since=<cursor>
// returns only what was added or changed, the CLI's `meetings live` snapshot
// and --follow (until the recording stops); reading live needs the admin's
// 实时读取 switch (with JWT_SECRET: a listed user, refused, then switched on).
// Plain HTTP against a running server with its own (throwaway) database:
//
//   ADMIN_PASSWORD=… [JWT_SECRET=…] node scripts/test-live-api.mjs http://localhost:3002
//
// The admin password session records (as the recording page would) and
// creates the API token.
import { spawn } from "child_process";
import { createHash } from "crypto";
import { SignJWT } from "jose";

const [base] = process.argv.slice(2);
const { ADMIN_PASSWORD, JWT_SECRET } = process.env;
if (!base || !ADMIN_PASSWORD) {
  console.error("usage: ADMIN_PASSWORD=… node scripts/test-live-api.mjs <baseUrl>");
  process.exit(2);
}
let failures = 0;
const expect = (cond, msg) => {
  console.log(`${cond ? "✓" : "✗"} ${msg}`);
  if (!cond) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const cookies = [];
async function call(path, { method = "GET", body, token, cookie } = {}) {
  const res = await fetch(base + path, {
    method,
    redirect: "manual",
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : { Cookie: cookie ?? cookies.join("; ") }),
      Origin: base,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await res.clone().json();
  } catch {
    // not JSON
  }
  return { status: res.status, json, res };
}

// --- sign in, token, meeting ---
const login = await call("/api/admin/auth", { method: "POST", body: { password: ADMIN_PASSWORD } });
for (const c of login.res.headers.getSetCookie?.() ?? []) cookies.push(c.split(";")[0]);
expect(login.status === 200 && cookies.some((c) => c.startsWith("auth_token=")), "admin password session");
const tok = await call("/api/tokens", { method: "POST", body: { name: "live test" } });
const token = tok.json?.token;
expect(typeof token === "string" && token.startsWith("abl_"), "API token created");
const created = await call("/api/meetings", { method: "POST", body: { settings: { translationMode: "two_way" } } });
const id = created.json?.id;
expect(typeof id === "string", "meeting created");

const save = (entries, live) => call(`/api/meetings/${id}/entries`, { method: "PUT", body: { entries, live, durationMs: 9000 } });
const entry = (n, extra = {}) => ({ id: `e${n}`, speaker: "1:1", language: "en", originalText: `Sentence ${n}.`, startMs: n * 1000, endMs: n * 1000 + 800, ...extra });

// --- not live yet ---
let r = await call("/api/v1/meetings/live", { token });
expect(r.status === 200 && r.json.meetings.length === 0, "nothing live before the first heartbeat");

// --- heartbeat with nothing said yet ---
await save([], true);
r = await call("/api/v1/meetings/live", { token });
expect(r.json.meetings.length === 1 && r.json.meetings[0].id === id && r.json.meetings[0].live === true, "heartbeat → listed live (nothing said yet)");

// --- sentences, cursor, since ---
await save([entry(1), entry(2)], true);
r = await call(`/api/v1/meetings/${id}`, { token });
const c1 = r.json.meeting.cursor;
expect(r.json.meeting.live === true && r.json.meeting.entries.length === 2 && typeof c1 === "number", `full read: 2 sentences, live, cursor ${c1}`);
r = await call(`/api/v1/meetings/${id}?since=${c1}`, { token });
expect(r.json.meeting.entries.length === 0 && r.json.meeting.cursor === c1, "since=cursor, nothing new → no sentences, same cursor");
await save([entry(3), entry(2, { translatedText: "句子 2。" })], true);
r = await call(`/api/v1/meetings/${id}?since=${c1}`, { token });
const ids = r.json.meeting.entries.map((e) => e.id).join(",");
const c2 = r.json.meeting.cursor;
expect(ids === "e2,e3" && c2 > c1, `since → the new one and the changed one (${ids}), cursor ${c1} → ${c2}`);
expect(r.json.meeting.entries.find((e) => e.id === "e2")?.translatedText === "句子 2。", "the changed sentence carries its translation");
r = await call(`/api/v1/meetings/${id}?since=0`, { token });
expect(r.json.meeting.entries.length === 3, "since=0 → everything");
r = await call(`/api/v1/meetings/${id}?since=abc`, { token });
expect(r.status === 400, "since=abc → 400");
r = await call(`/api/v1/meetings/${id}?since=1&format=md`, { token });
expect(r.status === 400, "since with format=md → 400");
r = await call(`/api/v1/meetings`, { token });
expect(r.json.meetings.find((m) => m.id === id)?.live === true, "the list says live too");
r = await call(`/api/v1/meetings/live`);
expect(r.status === 401, "no token → 401");

// --- CLI ---
const cli = (args, ms = 20000) =>
  new Promise((resolve) => {
    const p = spawn(process.execPath, ["public/abl.mjs", ...args], { env: { ...process.env, ABL_TOKEN: token, ABL_URL: base } });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    const timer = setTimeout(() => p.kill(), ms);
    p.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out, err });
    });
  });
let c = await cli(["meetings", "live"]);
expect(c.code === 0 && c.out.includes("Sentence 3.") && c.out.includes("句子 2"), "CLI snapshot: the live meeting as Markdown");

// --follow --json: prints what's there, then new and changed sentences, then stops
// (--interval 2 is raised to the 15 s minimum: the page saves every 30 s)
const follow = cli(["meetings", "live", "--follow", "--json", "--interval", "2"], 70000);
await sleep(3000);
await save([entry(4)], true);
await sleep(15000);
await save([entry(4, { translatedText: "句子 4。" })], true);
await sleep(15000);
await save([], false); // recording stopped
c = await follow;
const lines = c.out.trim().split("\n").map((l) => JSON.parse(l));
const types = lines.map((l) => `${l.type}:${l.id}`).join(" ");
expect(lines.filter((l) => l.type === "entry").map((l) => l.id).join(",") === "e1,e2,e3,e4", `follow: each sentence once (${types})`);
expect(lines.some((l) => l.type === "updated" && l.id === "e4" && l.translatedText === "句子 4。"), "follow: the translation arriving later → updated");
expect(lines.at(-1)?.type === "stopped" && c.code === 0, "follow: ends when the recording stops");

// --follow on a meeting it may not read: stops at once (no retry loop)
const t0 = Date.now();
c = await cli(["meetings", "live", "no-such-meeting-id", "--follow", "--json"], 20000);
expect(c.code === 1 && /404/.test(c.err) && Date.now() - t0 < 10000, `follow: a refused read (404) ends it, no retrying (${c.err.trim()})`);

// --- stopped ---
r = await call("/api/v1/meetings/live", { token });
expect(r.json.meetings.length === 0, "stopped → not listed live");
c = await cli(["meetings", "live"]);
expect(c.code === 2 && c.err.includes("No meeting"), "CLI: nothing live → says so, exit 2");

// --- the admin's 实时读取 switch (a listed user signs in with a code) ---
if (JWT_SECRET) {
  const enc = (x) => new TextEncoder().encode(x);
  const email = `live.${Date.now()}@example.com`;
  const add = await call("/api/admin/users", { method: "POST", body: { email, name: "Live Test" } });
  expect(add.status === 200, "listed user added");
  // What /api/auth/send-code hands the browser (scripts/test-accounts.mjs)
  const otpHash = createHash("sha256").update(`123456${JWT_SECRET}`).digest("hex");
  const challengeToken = await new SignJWT({ email, otpHash })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(enc(`${JWT_SECRET}:otp-challenge`));
  const v = await call("/api/auth/verify-code", { method: "POST", body: { code: "123456", challengeToken }, cookie: "" });
  const userCookie = (v.res.headers.getSetCookie?.() ?? []).map((x) => x.split(";")[0]).find((x) => x.startsWith("auth_token="));
  expect(!!userCookie, "user signed in");
  let me = await call("/api/auth/me", { cookie: userCookie });
  expect(me.json?.liveApi === false, "a user without the switch: /api/auth/me liveApi false (the page sends no heartbeat)");
  const ut = (await call("/api/tokens", { method: "POST", body: { name: "u" }, cookie: userCookie })).json?.token;
  const um = (await call("/api/meetings", { method: "POST", body: { settings: {} }, cookie: userCookie })).json?.id;
  r = await call("/api/v1/meetings/live", { token: ut });
  expect(r.status === 403 && r.json?.code === "live_not_allowed", "without the switch: /live → 403 live_not_allowed");
  r = await call(`/api/v1/meetings/${um}?since=0`, { token: ut });
  expect(r.status === 403, "without the switch: since → 403");
  r = await call(`/api/v1/meetings/${um}`, { token: ut });
  expect(r.status === 200, "without the switch: reading the saved meeting still works");
  c = await new Promise((resolve) => {
    const p = spawn(process.execPath, ["public/abl.mjs", "meetings", "live", "--follow"], { env: { ...process.env, ABL_TOKEN: ut, ABL_URL: base } });
    let err = "";
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => resolve({ code, err }));
  });
  expect(c.code === 1 && c.err.includes("403"), "CLI without the switch: says why and exits");
  const id2 = add.json?.user?.id;
  const sw = await call("/api/admin/users", { method: "PATCH", body: { id: id2, liveApi: true } });
  expect(sw.status === 200 && sw.json?.user?.liveApi === true, "admin switches 实时读取 on");
  me = await call("/api/auth/me", { cookie: userCookie });
  expect(me.json?.liveApi === true, "/api/auth/me liveApi true");
  r = await call("/api/v1/meetings/live", { token: ut });
  expect(r.status === 200, "with the switch: /live → 200");
  r = await call(`/api/v1/meetings/${um}?since=0`, { token: ut });
  expect(r.status === 200, "with the switch: since → 200");
} else console.log("(JWT_SECRET not set: the 实时读取 switch not tested)");

console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
