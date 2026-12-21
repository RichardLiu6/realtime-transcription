// Usage batched in Redis (lib/usage.ts): the first use after a minute is
// written at once, later ones add up in Redis (`usage:pending`) and reach
// Postgres before every read (admin usage page). Plain HTTP against a
// running server with its own (throwaway) database and scripts/fake-upstash.mjs
// as its Redis:
//
//   node scripts/fake-upstash.mjs 8079 &
//   KV_REST_API_URL=http://localhost:8079 KV_REST_API_TOKEN=test DATABASE_URL=… npm run start -- -p 3002
//   ADMIN_PASSWORD=… node scripts/test-usage-batch.mjs http://localhost:3002 http://localhost:8079
const [base, redis] = process.argv.slice(2);
const { ADMIN_PASSWORD } = process.env;
if (!base || !redis || !ADMIN_PASSWORD) {
  console.error("usage: ADMIN_PASSWORD=… node scripts/test-usage-batch.mjs <baseUrl> <fakeUpstashUrl>");
  process.exit(2);
}
let failures = 0;
const expect = (cond, msg) => {
  console.log(`${cond ? "✓" : "✗"} ${msg}`);
  if (!cond) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const cookies = [];
async function call(path, { method = "GET", body } = {}) {
  const res = await fetch(base + path, {
    method,
    redirect: "manual",
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), Cookie: cookies.join("; "), Origin: base },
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
const state = async () => (await fetch(`${redis}/_state`)).json();
const pending = (s) => Object.values(s["usage:pending"] ?? {}).length;
// The admin page's seconds for the admin-password session ("admin")
async function adminSeconds() {
  const r = await call("/api/admin/usage");
  return r.json?.users?.find((u) => u.email === "admin")?.sttSeconds ?? 0;
}

await fetch(`${redis}/_reset`, { method: "POST" });
const login = await call("/api/admin/auth", { method: "POST", body: { password: ADMIN_PASSWORD } });
for (const c of login.res.headers.getSetCookie?.() ?? []) cookies.push(c.split(";")[0]);
expect(login.status === 200 && cookies.some((c) => c.startsWith("auth_token=")), "admin password session");
const before = await adminSeconds();

const report = (seconds) => call("/api/usage", { method: "POST", body: { type: "stt", seconds } });
// after(): the write happens after the response
await report(10);
await sleep(1500);
let s = await state();
expect(pending(s) === 0 && s["usage:flush-due"] === "1", "first use: written at once, the next minute's flush is booked");

await report(20);
await report(30);
await sleep(1500);
s = await state();
const secondsField = Object.entries(s["usage:pending"] ?? {}).find(([k]) => k.endsWith("\u001fseconds"));
expect(Number(secondsField?.[1]) === 50, `later uses add up in Redis (${secondsField?.[1]} s pending)`);
expect(Number(Object.entries(s["usage:pending"] ?? {}).find(([k]) => k.endsWith("\u001fcalls"))?.[1]) === 2, "…with their call count");

const after = await adminSeconds();
expect(after - before === 60, `the admin page writes what is pending first: +${after - before} s (10 + 20 + 30)`);
s = await state();
expect(!s["usage:pending"] && !s["usage:flushing"] && !s["usage:flush-lock"], "Redis buffer emptied, lock released");
expect((await adminSeconds()) === after, "reading again adds nothing");

// A flush that stopped half-way: its hash is finished by the next one
await fetch(`${redis}/pipeline`, {
  method: "POST",
  body: JSON.stringify([["HINCRBYFLOAT", "usage:flushing", `admin\u001f${new Date().toISOString().slice(0, 7)}\u001fstt\u001fsoniox\u001fseconds`, 7]]),
});
await report(5);
await sleep(1500);
const last = await adminSeconds();
expect(last - after === 12, `a leftover half-done flush + new use both counted: +${last - after} s (7 + 5)`);

console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
