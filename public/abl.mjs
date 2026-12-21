#!/usr/bin/env node
// ABL Translate CLI: read your saved meetings with a personal API token
// (create one in the app: user menu → API 令牌 / API tokens). No
// dependencies, Node 18+. Served by the app at /abl.mjs:
//
//   curl -O https://translate.americanbestlife.com/abl.mjs
//
//   export ABL_TOKEN=abl_…                       # the token (required)
//   export ABL_URL=https://translate.americanbestlife.com   # optional
//
//   node abl.mjs meetings list [--q <text>] [--json]
//   node abl.mjs meetings get <id> [--format md|txt|json] [--out <file>]
//   node abl.mjs meetings export [--q <text>] [--format md|txt|json] [--dir <folder>]
//   node abl.mjs meetings live [<id>] [--json] [--since <cursor>]
//     A meeting being recorded right now, read when you need it: what was
//     said so far (Markdown; --json: with its "cursor"), or with --since
//     only the sentences added or changed after an earlier read (JSON, with
//     the new cursor). Only finished sentences, saved every 30 s. Needs the
//     admin's 实时读取 switch on the account.

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const BASE = (process.env.ABL_URL || "https://translate.americanbestlife.com").replace(/\/+$/, "");
const TOKEN = process.env.ABL_TOKEN;

function usage(code = 0) {
  console.log(`Usage:
  abl meetings list [--q <text>] [--json]
  abl meetings get <id> [--format md|txt|json] [--out <file>]
  abl meetings export [--q <text>] [--format md|txt|json] [--dir <folder>]
  abl meetings live [<id>] [--json] [--since <cursor>]

Environment: ABL_TOKEN (required), ABL_URL (default ${BASE})`);
  process.exit(code);
}

function options(args) {
  const opts = { _: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = args[i + 1];
      if (next === undefined || next.startsWith("--")) opts[key] = true;
      else opts[key] = args[++i];
    } else opts._.push(a);
  }
  return opts;
}

class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function api(path) {
  const res = await fetch(BASE + path, { headers: { Authorization: `Bearer ${TOKEN}` } });
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    try {
      message += `: ${(await res.json()).error}`;
    } catch {
      // not JSON
    }
    throw new ApiError(message, res.status);
  }
  return res;
}

const clock = (ms) => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

async function list(opts) {
  const q = typeof opts.q === "string" ? `?q=${encodeURIComponent(opts.q)}` : "";
  const { meetings } = await (await api(`/api/v1/meetings${q}`)).json();
  if (opts.json) return console.log(JSON.stringify(meetings, null, 2));
  for (const m of meetings) {
    const date = m.createdAt.slice(0, 16).replace("T", " ");
    console.log(`${m.id}  ${date}  ${clock(m.durationMs).padStart(6)}  ${String(m.entryCount).padStart(4)}  ${m.title || "(untitled)"}${m.shared ? "  [shared]" : ""}`);
  }
  if (meetings.length === 0) console.error("No meetings.");
}

async function fetchMeeting(id, format) {
  const res = await api(`/api/v1/meetings/${encodeURIComponent(id)}${format === "json" ? "" : `?format=${format}`}`);
  return format === "json" ? JSON.stringify((await res.json()).meeting, null, 2) + "\n" : await res.text();
}

const formatOf = (opts) => {
  const f = typeof opts.format === "string" ? opts.format : "md";
  if (!["md", "txt", "json"].includes(f)) usage(1);
  return f;
};

async function get(opts) {
  const id = opts._[0];
  if (!id) usage(1);
  const body = await fetchMeeting(id, formatOf(opts));
  if (typeof opts.out === "string") {
    await writeFile(opts.out, body);
    console.error(`Wrote ${opts.out}`);
  } else process.stdout.write(body);
}

async function exportAll(opts) {
  const format = formatOf(opts);
  const dir = typeof opts.dir === "string" ? opts.dir : "abl-meetings";
  const q = typeof opts.q === "string" ? `?q=${encodeURIComponent(opts.q)}` : "";
  const { meetings } = await (await api(`/api/v1/meetings${q}`)).json();
  await mkdir(dir, { recursive: true });
  for (const m of meetings) {
    const safe = (m.title || "untitled").replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 60);
    const file = join(dir, `${m.createdAt.slice(0, 10)}_${safe}_${m.id.slice(0, 6)}.${format}`);
    await writeFile(file, await fetchMeeting(m.id, format));
    console.error(`Wrote ${file}`);
  }
  console.error(`${meetings.length} meeting(s) in ${dir}/`);
}

// --- Live: a meeting being recorded right now
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function speakerName(meeting, id) {
  return meeting.speakers?.find((s) => s.id === id)?.label || id || "?";
}

function line(meeting, e) {
  const out = [`[${clock(e.startMs)}] ${speakerName(meeting, e.speaker)}${e.language ? ` (${e.language})` : ""}: ${e.originalText}`];
  if (e.translatedText) out.push(`    → ${e.translatedText}`);
  for (const [lang, text] of Object.entries(e.translations ?? {})) {
    if (lang !== e.language) out.push(`    → ${lang}: ${text}`);
  }
  return out.join("\n");
}

async function live(opts) {
  let id = opts._[0];
  if (!id) {
    const { meetings } = await (await api("/api/v1/meetings/live")).json();
    if (meetings.length === 0) {
      console.error("No meeting is being recorded right now (yours or shared with you).");
      process.exit(2);
    }
    if (meetings.length > 1) {
      console.error(`${meetings.length} meetings are being recorded; reading the newest. Pass an id for another:`);
      for (const m of meetings) console.error(`  ${m.id}  ${m.createdAt.slice(0, 16).replace("T", " ")}  ${m.title || "(untitled)"}  ${m.ownerName}`);
    }
    id = meetings[0].id;
  }
  if (opts.since !== undefined && !opts.follow) {
    if (!/^\d+$/.test(String(opts.since))) usage(1);
    const { meeting } = await (await api(`/api/v1/meetings/${encodeURIComponent(id)}?since=${opts.since}`)).json();
    console.log(JSON.stringify(meeting, null, 2));
    return;
  }
  if (!opts.follow) {
    process.stdout.write(await fetchMeeting(id, opts.json ? "json" : "md"));
    return;
  }
  // Not documented, off by default (owner's call 2026-12-21: read on demand).
  // ABL_FOLLOW=1 turns it on; the server lets only admin accounts read
  // changes more often than every 30 s.
  if (process.env.ABL_FOLLOW !== "1") {
    console.error("--follow is off. Read on demand instead: meetings live, then meetings live --since <cursor>.");
    process.exit(1);
  }
  // The recording page saves every 30 s: polling faster finds nothing new
  const interval = Math.max(15, Number(opts.interval) || 30) * 1000;
  const seen = new Map(); // id → JSON of what was printed
  let cursor;
  let notLive = 0;
  for (;;) {
    let meeting;
    try {
      const path = `/api/v1/meetings/${encodeURIComponent(id)}${cursor === undefined ? "" : `?since=${cursor}`}`;
      meeting = (await (await api(path)).json()).meeting;
    } catch (error) {
      // Refused (token, access, the meeting gone, daily limit): retrying
      // can't help, stop. A network hiccup or a server error: keep following
      if (error instanceof ApiError && error.status >= 400 && error.status < 500) throw error;
      console.error(`(${error.message}; retrying)`);
      await sleep(interval);
      continue;
    }
    if (cursor === undefined && !opts.json) {
      console.log(`# ${meeting.title || "(untitled)"} — ${meeting.live ? "live" : "not being recorded"} (${meeting.id})\n`);
    }
    for (const e of meeting.entries) {
      const json = JSON.stringify(e);
      if (seen.get(e.id) === json) continue;
      const updated = seen.has(e.id);
      seen.set(e.id, json);
      if (opts.json) console.log(JSON.stringify({ type: updated ? "updated" : "entry", speakerName: speakerName(meeting, e.speaker), ...e }));
      else console.log(updated ? `${line(meeting, e)}    (updated)` : line(meeting, e));
    }
    cursor = meeting.cursor;
    // Stopped (or the page went quiet): two reads in a row not live
    notLive = meeting.live ? 0 : notLive + 1;
    if (notLive >= 2) {
      if (opts.json) console.log(JSON.stringify({ type: "stopped", id }));
      else console.error("\nThe recording has stopped.");
      return;
    }
    await sleep(interval);
  }
}

const [group, command, ...rest] = process.argv.slice(2);
if (!group || group === "help" || group === "--help" || group === "-h") usage(0);
if (!TOKEN) {
  console.error("Set ABL_TOKEN to a personal API token (user menu → API tokens).");
  process.exit(1);
}
if (group !== "meetings") usage(1);
const opts = options(rest);
const run = { list, get, export: exportAll, live }[command];
if (!run) usage(1);
run(opts).catch((error) => {
  console.error(error.message);
  process.exit(1);
});
