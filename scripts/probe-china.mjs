#!/usr/bin/env node
// Can people in mainland China reach what a meeting needs? Asks Globalping
// (globalping.io, free, probes in Chinese cities on Tencent / Alibaba /
// China Unicom / Telecom networks) to open each address from there.
//
// Only what the BROWSER reaches directly matters from China: our site (the
// page and every /api call, incl. sign-in) and Soniox's WebSocket (audio goes
// straight there). Translation models (OpenRouter), Resend, Postgres… are
// called from Vercel in the US, so where their own servers sit doesn't change
// anything for a user in China.
//
//   node scripts/probe-china.mjs [--country CN] [--limit 5] [--only site,soniox]
//                                [--isp "China Mobile"] [--json] [--out results.json]
//   --isp: only probes on that network (Globalping "magic" match: "China
//   Mobile", "Chinanet", "China Unicom", "Tencent", "Alibaba"…) — home and
//   phone users are mostly on Mobile / Telecom / Unicom, not data centres
//   GLOBALPING_TOKEN=…  optional, raises the hourly limit (anonymous ≈ 250 tests/h)
//
// Exit code 1 when a required target fails on more than half of the probes
// (an `info` target — the *.vercel.app address, known to be blocked — never
// fails the run). Raw probe output of every failure is printed; --out keeps
// the full Globalping answers for later.

import { writeFileSync } from "node:fs";

const SITE = process.env.ABL_URL || "https://translate.americanbestlife.com";

// required: the meeting doesn't work without it. info: shown, never fails the run
const TARGETS = [
  { key: "site", label: "Site (sign-in page)", url: `${SITE}/login`, required: true },
  { key: "ping", label: "Site API (/api/ping)", url: `${SITE}/api/ping`, required: true },
  {
    key: "soniox",
    // Globalping can't send a WebSocket upgrade; any HTTP answer on the
    // WebSocket path means DNS, TLS (same host name, which is what gets
    // filtered) and the server got through
    label: "Speech recognition (Soniox)",
    url: "https://stt-rt.soniox.com/transcribe-websocket",
    required: true,
    anyStatus: true,
  },
  { key: "lark", label: "Lark sign-in", url: "https://accounts.larksuite.com/", required: false, anyStatus: true },
  { key: "platform", label: "Company platform", url: "https://ai.americanbestlife.com/", required: false, anyStatus: true },
  {
    key: "vercelapp",
    label: "*.vercel.app address (expected blocked)",
    url: "https://realtime-transcription-murex.vercel.app/api/ping",
    required: false,
    info: true,
  },
];

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : dflt;
};
const flag = (name) => args.includes(`--${name}`);
if (flag("help") || flag("h")) {
  console.log(
    "usage: node scripts/probe-china.mjs [--country CN] [--limit 5] [--only " +
      TARGETS.map((t) => t.key).join(",") +
      "] [--json] [--out file.json]"
  );
  process.exit(0);
}
const country = opt("country", "CN");
const limit = Math.max(1, Math.min(20, Number(opt("limit", "5")) || 5));
const isp = opt("isp", "");
// Globalping matches "magic" against city, country, network name, ASN…
const location = isp ? { magic: `${isp}+${country}`, limit } : { country, limit };
const only = opt("only", "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const asJson = flag("json");
const outFile = opt("out", "");

const API = "https://api.globalping.io/v1/measurements";
const headers = { "Content-Type": "application/json", "User-Agent": "abl-probe-china/1" };
if (process.env.GLOBALPING_TOKEN) headers.Authorization = `Bearer ${process.env.GLOBALPING_TOKEN}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function measure(target) {
  const u = new URL(target.url);
  const body = {
    type: "http",
    target: u.hostname,
    locations: [location],
    measurementOptions: {
      protocol: u.protocol === "http:" ? "HTTP" : "HTTPS",
      request: { method: "HEAD", path: u.pathname, ...(u.search ? { query: u.search.slice(1) } : {}) },
    },
  };
  const res = await fetch(API, { method: "POST", headers, body: JSON.stringify(body) });
  const created = await res.json().catch(() => ({}));
  if (!res.ok || !created.id) {
    // Globalping's own answer, as is (rate limit, no probes in that country…)
    throw new Error(`Globalping ${res.status}: ${JSON.stringify(created).slice(0, 300)}`);
  }
  // Poll until every probe finished (a blocked host takes up to ~15 s)
  const deadline = Date.now() + 60000;
  for (;;) {
    await sleep(1500);
    const r = await fetch(`${API}/${created.id}`, { headers });
    const data = await r.json();
    if (data.status !== "in-progress" || Date.now() > deadline) return { id: created.id, ...data };
  }
}

function summarize(target, data) {
  const probes = (data.results ?? []).map(({ probe, result }) => {
    const code = result.statusCode;
    const ok = result.status === "finished" && (target.anyStatus ? code > 0 : code >= 200 && code < 400);
    return {
      where: [probe.city, probe.state, probe.network].filter(Boolean).join(" · "),
      asn: probe.asn,
      ok,
      status: result.status,
      code,
      ms: result.timings?.total ?? null,
      // First line of the probe's own output: the HTTP status line, or the
      // error (ECONNRESET = connection reset, a typical block)
      raw: (result.rawOutput ?? "").split("\n")[0].slice(0, 160),
    };
  });
  const okMs = probes.filter((p) => p.ok && p.ms != null).map((p) => p.ms).sort((a, b) => a - b);
  const okCount = probes.filter((p) => p.ok).length;
  const median = okMs.length ? okMs[Math.floor(okMs.length / 2)] : null;
  const passed = probes.length > 0 && okCount * 2 > probes.length;
  return { key: target.key, label: target.label, url: target.url, required: target.required, info: !!target.info, measurementId: data.id, okCount, total: probes.length, median, passed, probes };
}

const chosen = only.length ? TARGETS.filter((t) => only.includes(t.key)) : TARGETS;
if (!chosen.length) {
  console.error(`unknown --only; targets: ${TARGETS.map((t) => t.key).join(", ")}`);
  process.exit(2);
}

const startedAt = new Date().toISOString();
if (!asJson) console.log(`Probing from ${country}${isp ? ` · ${isp}` : ""} (${limit} probes per target) · ${startedAt}\n`);

// All targets at once: each measurement waits on its slowest probe anyway
const summaries = await Promise.all(
  chosen.map(async (t) => {
    try {
      return summarize(t, await measure(t));
    } catch (e) {
      return { key: t.key, label: t.label, url: t.url, required: t.required, info: !!t.info, error: String(e.message ?? e), okCount: 0, total: 0, passed: false, probes: [] };
    }
  })
);

let failed = false;
for (const s of summaries) {
  const counts = s.required && !s.passed;
  if (counts) failed = true;
  if (asJson) continue;
  const mark = s.passed ? "✓" : s.info ? "·" : s.required ? "✗" : "⚠";
  const fig = s.error ? s.error : `${s.okCount}/${s.total} probes ok${s.median != null ? ` · median ${s.median} ms` : ""}`;
  console.log(`${mark} ${s.label}: ${fig}`);
  console.log(`    ${s.url}${s.measurementId ? `  (globalping ${s.measurementId})` : ""}`);
  for (const p of s.probes) {
    const line = p.ok ? `${p.code} · ${p.ms} ms` : `${p.status}${p.code ? ` ${p.code}` : ""} · ${p.raw}`;
    console.log(`    ${p.ok ? " " : "!"} ${p.where.padEnd(48).slice(0, 48)} ${line}`);
  }
  console.log("");
}

const report = { startedAt, country, isp: isp || null, limit, site: SITE, failed, targets: summaries };
if (outFile) writeFileSync(outFile, JSON.stringify(report, null, 2));
if (asJson) console.log(JSON.stringify(report, null, 2));
else console.log(failed ? "FAILED: a required target is unreachable from most probes" : "OK: every required target reachable from most probes");
process.exit(failed ? 1 : 0);
