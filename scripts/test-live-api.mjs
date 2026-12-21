// Reading a meeting while it is recorded (API + CLI): the recording page's
// heartbeat makes it live, /api/v1/meetings/live lists it, ?since=<cursor>
// returns only what was added or changed, the CLI's `meetings live` snapshot
// and --follow (until the recording stops).
// Plain HTTP against a running server with its own (throwaway) database:
//
//   ADMIN_PASSWORD=… node scripts/test-live-api.mjs http://localhost:3002
//
// The admin password session records (as the recording page would) and
// creates the API token.
import { spawn } from "child_process";

const [base] = process.argv.slice(2);
const { ADMIN_PASSWORD } = process.env;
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
async function call(path, { method = "GET", body, token } = {}) {
  const res = await fetch(base + path, {
    method,
    redirect: "manual",
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : { Cookie: cookies.join("; ") }),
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
const follow = cli(["meetings", "live", "--follow", "--json", "--interval", "2"], 30000);
await sleep(3000);
await save([entry(4)], true);
await sleep(2500);
await save([entry(4, { translatedText: "句子 4。" })], true);
await sleep(2500);
await save([], false); // recording stopped
c = await follow;
const lines = c.out.trim().split("\n").map((l) => JSON.parse(l));
const types = lines.map((l) => `${l.type}:${l.id}`).join(" ");
expect(lines.filter((l) => l.type === "entry").map((l) => l.id).join(",") === "e1,e2,e3,e4", `follow: each sentence once (${types})`);
expect(lines.some((l) => l.type === "updated" && l.id === "e4" && l.translatedText === "句子 4。"), "follow: the translation arriving later → updated");
expect(lines.at(-1)?.type === "stopped" && c.code === 0, "follow: ends when the recording stops");

// --- stopped ---
r = await call("/api/v1/meetings/live", { token });
expect(r.json.meetings.length === 0, "stopped → not listed live");
c = await cli(["meetings", "live"]);
expect(c.code === 2 && c.err.includes("No meeting"), "CLI: nothing live → says so, exit 2");

console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
