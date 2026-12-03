// Connection check (/diagnose): what this browser, on this network, can
// reach — our server, Soniox's WebSocket, a real translation, Lark sign-in
// hosts. Built for users in mainland China: every service is reached
// directly from the browser except OpenRouter (server-side, so only the
// /api/translate round trip is measured). Client only.

export type CheckId = "server" | "soniox" | "translate" | "lark" | "platform";
// skip: not run (signed out: translation needs a login)
export type CheckStatus = "ok" | "slow" | "fail" | "skip";

export interface CheckResult {
  id: CheckId;
  status: CheckStatus;
  // The figure shown beside the status
  ms?: number;
  // Why it failed / is slow, a code the page explains (dg_<id>_<reason>)
  reason?: string;
  // Raw error text (Soniox's message, HTTP status), shown small
  error?: string;
  detail: Record<string, string | number>;
}

export const SONIOX_WS_URL = "wss://stt-rt.soniox.com/transcribe-websocket";
export const HOSTS: Record<"lark" | "platform", string> = {
  lark: "https://accounts.larksuite.com/",
  platform: "https://ai.americanbestlife.com/",
};

// Above these (ms) a working check reads as slow
export const SLOW = {
  server: 800,
  sonioxConnect: 2000,
  sonioxFirst: 3000,
  translate: 5000,
  host: 3000,
};

const SERVER_ROUNDS = 5;
const SILENCE_SECONDS = 3;
const FRAME_MS = 100;

class TimeoutError extends Error {
  constructor() {
    super("timeout");
  }
}

async function timedFetch(url: string, init: RequestInit, timeoutMs: number): Promise<{ res: Response; ms: number }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const t0 = performance.now();
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal, cache: "no-store" });
    // Count the body too: a connection that stalls mid-answer is slow
    if (res.type !== "opaque") await res.clone().arrayBuffer();
    return { res, ms: Math.round(performance.now() - t0) };
  } catch (e) {
    if (ctrl.signal.aborted) throw new TimeoutError();
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

// 1. Our server: a few round trips to /api/ping (no database)
export async function checkServer(): Promise<CheckResult> {
  const times: number[] = [];
  let failures = 0;
  let region = "";
  let lastError = "";
  for (let i = 0; i < SERVER_ROUNDS; i++) {
    try {
      const { res, ms } = await timedFetch(`/api/ping?i=${i}&_=${Date.now()}`, {}, 8000);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      region = ((await res.json()) as { region?: string }).region || region;
      times.push(ms);
    } catch (e) {
      failures++;
      lastError = e instanceof TimeoutError ? "timeout" : e instanceof Error ? e.message : String(e);
    }
  }
  if (times.length === 0) {
    return { id: "server", status: "fail", reason: "fail", error: lastError, detail: { failures } };
  }
  const med = median(times);
  const worst = Math.max(...times);
  const detail: Record<string, string | number> = { median: med, worst, rounds: SERVER_ROUNDS, failures };
  if (region) detail.region = region;
  if (failures > 0) return { id: "server", status: "slow", ms: med, reason: "unstable", error: lastError, detail };
  return { id: "server", status: med > SLOW.server ? "slow" : "ok", ms: med, reason: med > SLOW.server ? "slow" : undefined, detail };
}

// 2. Soniox: the real path a recording takes — a temporary key from our
// server, the WebSocket, the start message, 3 s of silence, end of audio.
// Billed by Soniox like any recording (a few seconds), attributed to the
// user through the key's client_reference_id; not reported to /api/usage.
export async function checkSoniox(): Promise<CheckResult> {
  const detail: Record<string, string | number> = {};
  let apiKey: string;
  try {
    const { res, ms } = await timedFetch("/api/soniox-token", { method: "POST" }, 10000);
    detail.token = ms;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    apiKey = ((await res.json()) as { api_key?: string }).api_key ?? "";
    if (!apiKey) throw new Error("no key");
  } catch (e) {
    return { id: "soniox", status: "fail", reason: "token", error: e instanceof Error ? e.message : String(e), detail };
  }

  return new Promise<CheckResult>((resolve) => {
    let done = false;
    let ws: WebSocket;
    let streamTimer: ReturnType<typeof setInterval> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let startSentAt = 0;
    let messages = 0;
    let audioEnded = false;
    const t0 = performance.now();

    const finish = (result: Omit<CheckResult, "id" | "detail">) => {
      if (done) return;
      done = true;
      clearInterval(streamTimer);
      clearTimeout(deadline);
      try {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close();
      } catch {}
      resolve({ id: "soniox", ...result, detail });
    };
    const fail = (reason: string, error?: string) => finish({ status: "fail", reason, error });
    const verdict = () => {
      const connect = detail.connect as number;
      const first = detail.firstResponse as number;
      const slow = connect > SLOW.sonioxConnect || first > SLOW.sonioxFirst;
      finish({ status: slow ? "slow" : "ok", ms: first, reason: slow ? "slow" : undefined });
    };

    try {
      ws = new WebSocket(SONIOX_WS_URL);
    } catch (e) {
      return resolve({ id: "soniox", status: "fail", reason: "connect", error: String(e), detail });
    }
    ws.binaryType = "arraybuffer";
    deadline = setTimeout(() => fail(startSentAt ? "noresponse" : "connect", "timeout"), 10000);

    ws.onopen = () => {
      detail.connect = Math.round(performance.now() - t0);
      clearTimeout(deadline);
      ws.send(
        JSON.stringify({
          api_key: apiKey,
          model: "stt-rt-v6",
          audio_format: "pcm_s16le",
          sample_rate: 16000,
          num_channels: 1,
          language_hints: ["zh", "en"],
          enable_endpoint_detection: true,
        })
      );
      startSentAt = performance.now();
      let sent = 0;
      const frames = (SILENCE_SECONDS * 1000) / FRAME_MS;
      // Real time, as the microphone would: 100 ms of 16 kHz int16 silence
      streamTimer = setInterval(() => {
        if (ws.readyState !== WebSocket.OPEN) return;
        if (sent < frames) {
          ws.send(new ArrayBuffer((16000 * 2 * FRAME_MS) / 1000));
          sent++;
          return;
        }
        clearInterval(streamTimer);
        ws.send(new ArrayBuffer(0)); // end of audio
        audioEnded = true;
        // Soniox answers `finished`; give it a few seconds
        deadline = setTimeout(() => (messages > 0 ? verdict() : fail("noresponse", "timeout")), 6000);
      }, FRAME_MS);
    };
    ws.onmessage = (ev) => {
      let data: { error_code?: number; error_message?: string; finished?: boolean } = {};
      try {
        data = typeof ev.data === "string" ? JSON.parse(ev.data) : {};
      } catch {}
      messages++;
      if (detail.firstResponse === undefined) detail.firstResponse = Math.round(performance.now() - startSentAt);
      if (data.error_code || data.error_message) {
        return fail("error", [data.error_code, data.error_message].filter(Boolean).join(" "));
      }
      if (data.finished) {
        detail.messages = messages;
        verdict();
      }
    };
    ws.onerror = () => {
      // onclose follows with the code
    };
    ws.onclose = (ev) => {
      if (done) return;
      const code = `close ${ev.code}${ev.reason ? ` ${ev.reason}` : ""}`;
      if (detail.connect === undefined) return fail("connect", code);
      if (messages > 0 && audioEnded) return verdict();
      fail(messages > 0 ? "dropped" : "noresponse", code);
    };
  });
}

// 2b. Signed out (no key to be had): can this network reach Soniox at
// all? Open the WebSocket and send a start message without a key; Soniox
// answers 401 "Missing API key" and closes. That answer is the proof —
// DNS, TLS, the WebSocket upgrade and a reply all got through. Nothing is
// transcribed or billed.
export async function checkSonioxReach(): Promise<CheckResult> {
  const detail: Record<string, string | number> = { mode: "reach" };
  return new Promise<CheckResult>((resolve) => {
    let done = false;
    let ws: WebSocket;
    let startSentAt = 0;
    const t0 = performance.now();
    const finish = (result: Omit<CheckResult, "id" | "detail">) => {
      if (done) return;
      done = true;
      clearTimeout(deadline);
      try {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close();
      } catch {}
      resolve({ id: "soniox", ...result, detail });
    };
    const deadline = setTimeout(() => finish({ status: "fail", reason: startSentAt ? "noresponse" : "connect", error: "timeout" }), 10000);
    try {
      ws = new WebSocket(SONIOX_WS_URL);
    } catch (e) {
      clearTimeout(deadline);
      return resolve({ id: "soniox", status: "fail", reason: "connect", error: String(e), detail });
    }
    ws.onopen = () => {
      detail.connect = Math.round(performance.now() - t0);
      ws.send(JSON.stringify({ api_key: "", model: "stt-rt-v6", audio_format: "pcm_s16le", sample_rate: 16000, num_channels: 1 }));
      startSentAt = performance.now();
    };
    ws.onmessage = () => {
      detail.firstResponse = Math.round(performance.now() - startSentAt);
      const slow = (detail.connect as number) > SLOW.sonioxConnect || detail.firstResponse > SLOW.sonioxFirst;
      finish({ status: slow ? "slow" : "ok", ms: detail.firstResponse, reason: slow ? "slow" : "reach" });
    };
    ws.onclose = (ev) => {
      const code = `close ${ev.code}${ev.reason ? ` ${ev.reason}` : ""}`;
      finish({ status: "fail", reason: detail.connect === undefined ? "connect" : "noresponse", error: code });
    };
  });
}

// 3. A real translation (zh → en) through /api/translate
export async function checkTranslate(uiLocale: string): Promise<CheckResult> {
  try {
    const { res, ms } = await timedFetch(
      "/api/translate",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "大家好，我们现在开始开会。", sourceLang: "zh", targetLang: "en", uiLocale }),
      },
      20000
    );
    const data = (await res.json().catch(() => ({}))) as { translatedText?: string; model?: string; latencyMs?: number; error?: string };
    if (!res.ok || !data.translatedText) {
      return { id: "translate", status: "fail", reason: "fail", error: data.error || `HTTP ${res.status}`, detail: { total: ms } };
    }
    const detail: Record<string, string | number> = { total: ms, text: data.translatedText.slice(0, 80) };
    if (data.model) detail.model = data.model;
    if (typeof data.latencyMs === "number") detail.modelMs = data.latencyMs;
    const slow = ms > SLOW.translate;
    return { id: "translate", status: slow ? "slow" : "ok", ms, reason: slow ? "slow" : undefined, detail };
  } catch (e) {
    return { id: "translate", status: "fail", reason: "fail", error: e instanceof TimeoutError ? "timeout" : String(e), detail: {} };
  }
}

// 4. Lark / our platform: an opaque (no-cors) fetch — it resolves when DNS,
// TLS and an HTTP answer got through, whatever the answer was. Twice, the
// faster one counts: the company platform (Vercel) cold-starts after a quiet
// spell and its first answer then takes 3 s+ (normally 0.6–0.9 s from the
// US) — that's the platform waking up, not this network. A slow network is
// slow both times. A first try that timed out isn't repeated.
export async function checkHost(id: "lark" | "platform"): Promise<CheckResult> {
  const url = HOSTS[id];
  const detail: Record<string, string | number> = { host: new URL(url).host };
  const times: number[] = [];
  let lastError: unknown;
  for (let i = 0; i < 2; i++) {
    try {
      const { ms } = await timedFetch(`${url}?_=${Date.now()}`, { mode: "no-cors", credentials: "omit" }, 8000);
      times.push(ms);
    } catch (e) {
      lastError = e;
      if (e instanceof TimeoutError) break;
    }
  }
  if (times.length === 0) {
    const timeout = lastError instanceof TimeoutError;
    const error = timeout ? "timeout" : lastError instanceof Error ? lastError.message : String(lastError);
    return { id, status: "fail", reason: timeout ? "timeout" : "unreachable", error, detail };
  }
  detail.tries = times.join(" / ");
  const ms = Math.min(...times);
  const slow = ms > SLOW.host;
  return { id, status: slow ? "slow" : "ok", ms, reason: slow ? "slow" : undefined, detail };
}

// 5. This browser
export interface BrowserInfo {
  userAgent: string;
  app: "ios" | "android" | "browser";
  timezone: string;
  language: string;
  site: string;
  online: boolean;
  connection?: string;
}

export function browserInfo(nativePlatform: string | null): BrowserInfo {
  const conn = (navigator as Navigator & {
    connection?: { effectiveType?: string; downlink?: number; rtt?: number; saveData?: boolean };
  }).connection;
  const parts = conn
    ? [
        conn.effectiveType,
        conn.downlink !== undefined ? `${conn.downlink} Mbps` : "",
        conn.rtt !== undefined ? `rtt ${conn.rtt} ms` : "",
        conn.saveData ? "save-data" : "",
      ].filter(Boolean)
    : [];
  return {
    userAgent: navigator.userAgent,
    app: nativePlatform === "ios" ? "ios" : nativePlatform === "android" ? "android" : "browser",
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "",
    language: navigator.language,
    site: window.location.host,
    online: navigator.onLine,
    ...(parts.length ? { connection: parts.join(", ") } : {}),
  };
}

// Overall verdict: the worst thing that affects a meeting first
export type Verdict = "ok" | "server" | "stt" | "translate" | "slow" | "login";

export function verdictOf(results: Partial<Record<CheckId, CheckResult>>): { verdict: Verdict; level: "good" | "warn" | "bad"; notes: Verdict[] } {
  const s = (id: CheckId) => results[id]?.status;
  const notes: Verdict[] = [];
  if (s("server") === "fail") notes.push("server");
  if (s("soniox") === "fail") notes.push("stt");
  if (s("translate") === "fail") notes.push("translate");
  if ((["server", "soniox", "translate"] as CheckId[]).some((id) => s(id) === "slow")) notes.push("slow");
  if (s("lark") === "fail" || s("platform") === "fail") notes.push("login");
  const verdict = notes[0] ?? "ok";
  const level = verdict === "server" || verdict === "stt" ? "bad" : verdict === "ok" ? "good" : "warn";
  return { verdict, level, notes };
}
