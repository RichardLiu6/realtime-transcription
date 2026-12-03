"use client";

// Connection check: one button runs every check a meeting depends on, from
// this device and network (lib/diagnose.ts), with a verdict in plain words,
// a copy-as-text and a send-to-admin (feedback topic `diagnose`). Opened
// from the user menu / phone settings, or by sending someone the URL.
// Public (middleware): the people who need it most may be the ones who
// can't sign in (no code arrives). Signed out, translation is skipped and
// speech recognition is a reachability test (checkSonioxReach).

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Check, CircleAlert, CircleMinus, CircleCheck, CircleX, Copy, Loader2, Send, Wifi } from "lucide-react";
import LanguageSwitcher from "@/components/LanguageSwitcher";
import { getLocale, useT, type TranslationKey } from "@/lib/i18n";
import {
  browserInfo,
  checkHost,
  checkServer,
  checkSoniox,
  checkSonioxReach,
  checkTranslate,
  verdictOf,
  type BrowserInfo,
  type CheckId,
  type CheckResult,
  type Verdict,
} from "@/lib/diagnose";

const CHECKS: CheckId[] = ["server", "soniox", "translate", "lark", "platform"];

type T = ReturnType<typeof useT>;

function nativePlatform(): string | null {
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean; getPlatform?: () => string } }).Capacitor;
  return cap?.isNativePlatform?.() ? (cap.getPlatform?.() ?? null) : null;
}

// The figures under a check, in the interface language
function figures(r: CheckResult, t: T): string[] {
  const d = r.detail;
  const n = (k: string) => (typeof d[k] === "number" ? (d[k] as number) : undefined);
  const out: string[] = [];
  if (r.id === "server") {
    if (n("median") !== undefined) out.push(t("dg_median", { ms: n("median")! }), t("dg_worst", { ms: n("worst")! }));
    if (n("failures")) out.push(t("dg_failures", { n: n("failures")!, total: n("rounds") ?? 5 }));
    if (d.region) out.push(String(d.region));
  } else if (r.id === "soniox") {
    if (n("token") !== undefined) out.push(t("dg_key", { ms: n("token")! }));
    if (n("connect") !== undefined) out.push(t("dg_connect", { ms: n("connect")! }));
    if (n("firstResponse") !== undefined) out.push(t("dg_first", { ms: n("firstResponse")! }));
  } else if (r.id === "translate") {
    if (n("total") !== undefined) out.push(t("dg_total", { ms: n("total")! }));
    if (n("modelMs") !== undefined) out.push(t("dg_model_ms", { ms: n("modelMs")! }));
    if (d.model) out.push(String(d.model));
  } else if (d.tries) {
    // Lark / platform: both tries (the faster counts; a cold start shows here)
    out.push(`${d.tries} ms`);
  }
  return out;
}

// What a failure / slowness means for a meeting
function explanation(r: CheckResult, t: T): string | null {
  if (r.status === "skip") return t("dg_translate_signin");
  if (r.id === "soniox" && r.detail.mode === "reach" && r.status === "ok") return t("dg_soniox_reach");
  if (r.status === "ok" || !r.reason) return null;
  if (r.id === "lark" || r.id === "platform") {
    const host = String(r.detail.host ?? "");
    const key = r.reason === "timeout" ? "dg_host_timeout" : r.reason === "slow" ? "dg_host_slow" : "dg_host_unreachable";
    return t(key, { host });
  }
  const key = `dg_${r.id}_${r.reason}` as TranslationKey;
  return t(key);
}

const VERDICT_KEY: Record<Verdict, TranslationKey> = {
  ok: "dg_v_ok",
  server: "dg_v_server",
  stt: "dg_v_stt",
  translate: "dg_v_translate",
  slow: "dg_v_slow",
  login: "dg_v_login",
};

// The same, under a worse headline ("transcription works" can't follow
// "recording won't work")
const NOTE_KEY: Record<Verdict, TranslationKey> = { ...VERDICT_KEY, translate: "dg_translate_fail", slow: "dg_v_slow_note" };

function statusLabel(s: CheckResult["status"], t: T) {
  return t(s === "ok" ? "dg_ok" : s === "slow" ? "dg_slow" : s === "skip" ? "dg_skip" : "dg_fail");
}

function appLabel(info: BrowserInfo, t: T) {
  return t(info.app === "ios" ? "dg_app_ios" : info.app === "android" ? "dg_app_android" : "dg_app_browser");
}

// The whole result as plain text (copy, and the feedback message)
function reportText(results: Partial<Record<CheckId, CheckResult>>, info: BrowserInfo, at: string, signedIn: boolean, t: T): string {
  const { notes } = verdictOf(results);
  const lines = [`${t("dg_title")} · ${at}`, ...(notes.length ? notes : (["ok"] as Verdict[])).map((v, i) => t((i ? NOTE_KEY : VERDICT_KEY)[v])), ""];
  for (const id of CHECKS) {
    const r = results[id];
    if (!r) continue;
    const mark = r.status === "ok" ? "✓" : r.status === "slow" ? "⚠" : r.status === "skip" ? "–" : "✗";
    const head = `${mark} ${t(`dg_${id}` as TranslationKey)}: ${statusLabel(r.status, t)}${r.ms !== undefined ? ` (${r.ms} ms)` : ""}`;
    lines.push(head);
    const figs = figures(r, t);
    if (figs.length) lines.push(`   ${figs.join(" · ")}`);
    const why = explanation(r, t);
    if (why) lines.push(`   ${why}`);
    if (r.error) lines.push(`   ${r.error}`);
  }
  lines.push(
    "",
    `${t("dg_app")}: ${appLabel(info, t)}`,
    `${t("dg_site")}: ${info.site}`,
    ...(signedIn ? [] : [t("dg_signed_out_short")]),
    `${t("dg_timezone")}: ${info.timezone} · ${info.language}`,
    ...(info.connection ? [`${t("dg_network")}: ${info.connection}`] : []),
    ...(info.online ? [] : [t("dg_offline")]),
    info.userAgent
  );
  return lines.join("\n");
}

export default function DiagnosePage() {
  const t = useT();
  const [results, setResults] = useState<Partial<Record<CheckId, CheckResult>>>({});
  const [current, setCurrent] = useState<CheckId | null>(null);
  const [running, setRunning] = useState(false);
  const [finishedAt, setFinishedAt] = useState<string | null>(null);
  const [info, setInfo] = useState<BrowserInfo | null>(null);
  const [sendState, setSendState] = useState<"idle" | "sending" | "sent" | "failed" | "limit">("idle");
  const [copied, setCopied] = useState(false);
  const runId = useRef(0);
  // null until /api/auth/me answers (it may not: then signed out)
  const [signedIn, setSignedIn] = useState<boolean | null>(null);

  useEffect(() => {
    document.title = t("dg_title");
  }, [t]);
  useEffect(() => {
    let live = true;
    fetch("/api/auth/me", { cache: "no-store" })
      .then((res) => live && setSignedIn(res.ok))
      .catch(() => live && setSignedIn(false));
    return () => {
      live = false;
    };
  }, []);
  // After hydration (the server has no navigator)
  useEffect(() => {
    const frame = requestAnimationFrame(() => setInfo(browserInfo(nativePlatform())));
    return () => cancelAnimationFrame(frame);
  }, []);

  const run = useCallback(async () => {
    const id = ++runId.current;
    setRunning(true);
    setResults({});
    setFinishedAt(null);
    setSendState("idle");
    setCopied(false);
    setInfo(browserInfo(nativePlatform()));
    const steps: Record<CheckId, () => Promise<CheckResult>> = {
      server: checkServer,
      soniox: signedIn ? checkSoniox : checkSonioxReach,
      translate: async () =>
        signedIn ? checkTranslate(getLocale()) : { id: "translate", status: "skip", reason: "signin", detail: {} },
      lark: () => checkHost("lark"),
      platform: () => checkHost("platform"),
    };
    // One at a time, so each timing is the network's, not contention's
    for (const check of CHECKS) {
      if (runId.current !== id) return;
      setCurrent(check);
      const r = await steps[check]().catch(
        (e): CheckResult => ({ id: check, status: "fail", reason: "fail", error: String(e), detail: {} })
      );
      if (runId.current !== id) return;
      setResults((prev) => ({ ...prev, [check]: r }));
    }
    setCurrent(null);
    setRunning(false);
    setFinishedAt(new Date().toLocaleString());
  }, [signedIn]);

  const done = finishedAt !== null && info !== null;
  const text = done ? reportText(results, info, finishedAt, signedIn === true, t) : "";
  const { level, notes } = verdictOf(results);

  const send = async () => {
    if (!done || sendState === "sending") return;
    setSendState("sending");
    // Compact structured copy for the admin page (≤ 4 KB, else dropped)
    const compact = Object.fromEntries(
      CHECKS.flatMap((id) => {
        const r = results[id];
        if (!r) return [];
        const { text: _text, ...detail } = r.detail;
        void _text;
        return [[id, { s: r.status, ms: r.ms, why: r.reason, err: r.error?.slice(0, 120), ...detail }]];
      })
    );
    try {
      const res = await fetch("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          topic: "diagnose",
          message: text.slice(0, 2000),
          context: {
            verdict: notes.join(",") || "ok",
            ...compact,
            app: info?.app,
            site: info?.site,
            timezone: info?.timezone,
            connection: info?.connection,
            locale: getLocale(),
            signedIn: signedIn === true,
            userAgent: info?.userAgent,
          },
        }),
      });
      setSendState(res.ok ? "sent" : res.status === 429 ? "limit" : "failed");
    } catch {
      setSendState("failed");
    }
  };

  const copy = () => {
    void navigator.clipboard?.writeText(text).then(() => setCopied(true));
  };

  return (
    <div className="min-h-dvh bg-background">
      <header className="safe-top safe-x sticky top-0 z-10 border-b border-border bg-background">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-2 px-4 py-2">
          <Link href={signedIn === false ? "/login" : "/"} className="inline-flex items-center gap-1 text-sm text-gray-700 hover:text-foreground">
            <ArrowLeft className="size-4" aria-hidden />
            {t(signedIn === false ? "dg_back_login" : "back_to_app")}
          </Link>
          <LanguageSwitcher />
        </div>
      </header>
      <main className="safe-x">
        <div className="mx-auto max-w-3xl px-4 py-6 pb-[max(1.5rem,var(--safe-bottom))]">
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <Wifi className="size-5" aria-hidden />
          {t("dg_title")}
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-gray-700">{t("dg_intro")}</p>
        {signedIn === false && (
          <p data-diagnose-signed-out className="mt-2 rounded-md bg-muted px-3 py-2 text-sm leading-relaxed text-gray-700">
            {t("dg_signed_out")}
          </p>
        )}

        <button
          type="button"
          onClick={() => void run()}
          disabled={running || signedIn === null}
          data-diagnose-start
          className="mt-5 inline-flex h-11 items-center gap-2 rounded-md bg-foreground px-5 text-base font-medium text-background hover:bg-foreground/90 disabled:opacity-60"
        >
          {running && <Loader2 className="size-4 animate-spin" aria-hidden />}
          {running ? t("dg_running") : finishedAt ? t("dg_again") : t("dg_start")}
        </button>

        {done && (
          <div
            role="status"
            data-diagnose-verdict={level}
            className={`mt-5 flex gap-3 rounded-md border p-3 ${
              level === "good"
                ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                : level === "warn"
                  ? "border-amber-300 bg-amber-50 text-amber-900"
                  : "border-red-300 bg-red-50 text-red-900"
            }`}
          >
            {level === "good" ? (
              <CircleCheck className="mt-0.5 size-5 shrink-0" aria-hidden />
            ) : level === "warn" ? (
              <CircleAlert className="mt-0.5 size-5 shrink-0" aria-hidden />
            ) : (
              <CircleX className="mt-0.5 size-5 shrink-0" aria-hidden />
            )}
            <div className="space-y-1 text-sm">
              <p className="font-semibold">{t(VERDICT_KEY[notes[0] ?? "ok"])}</p>
              {notes.slice(1).map((v) => (
                <p key={v}>{t(NOTE_KEY[v])}</p>
              ))}
            </div>
          </div>
        )}

        <ul className="mt-5 divide-y divide-border rounded-md border border-border">
          {CHECKS.map((id) => {
            const r = results[id];
            const active = current === id;
            const why = r ? explanation(r, t) : null;
            const desc = t(`dg_${id}_desc` as TranslationKey);
            return (
              <li key={id} className="flex gap-3 px-3 py-3" data-check={id} data-status={r?.status ?? (active ? "running" : "pending")}>
                <span className="mt-0.5 shrink-0" aria-hidden>
                  {r ? (
                    r.status === "ok" ? (
                      <CircleCheck className="size-5 text-emerald-700" />
                    ) : r.status === "slow" ? (
                      <CircleAlert className="size-5 text-amber-700" />
                    ) : r.status === "skip" ? (
                      <CircleMinus className="size-5 text-gray-500" />
                    ) : (
                      <CircleX className="size-5 text-red-700" />
                    )
                  ) : active ? (
                    <Loader2 className="size-5 animate-spin text-gray-600" />
                  ) : (
                    <span className="block size-5 rounded-full border-2 border-gray-300" />
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                    <p className="text-sm font-medium">{t(`dg_${id}` as TranslationKey)}</p>
                    <p
                      className={`text-sm tabular-nums ${
                        !r || r.status === "skip" ? "text-gray-600" : r.status === "ok" ? "text-emerald-700" : r.status === "slow" ? "text-amber-800" : "text-red-700"
                      }`}
                    >
                      {r ? `${statusLabel(r.status, t)}${r.ms !== undefined ? ` · ${r.ms} ms` : ""}` : active ? t("dg_testing") : t("dg_pending")}
                    </p>
                  </div>
                  <p className="mt-0.5 text-xs leading-snug text-gray-600">{desc}</p>
                  {r && figures(r, t).length > 0 && (
                    <p className="mt-1 text-xs tabular-nums text-gray-700">{figures(r, t).join(" · ")}</p>
                  )}
                  {why && (
                    <p className={`mt-1 text-sm ${r?.status === "fail" ? "text-red-800" : r?.status === "slow" ? "text-amber-900" : "text-gray-700"}`}>
                      {why}
                    </p>
                  )}
                  {r?.error && <p className="mt-0.5 break-all font-mono text-[11px] text-gray-600">{r.error}</p>}
                </div>
              </li>
            );
          })}
        </ul>

        {info && (
          <section className="mt-5 rounded-md border border-border p-3 text-xs text-gray-700">
            <h2 className="mb-1.5 text-sm font-medium text-foreground">{t("dg_browser")}</h2>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
              <dt className="text-gray-600">{t("dg_app")}</dt>
              <dd>{appLabel(info, t)}</dd>
              <dt className="text-gray-600">{t("dg_site")}</dt>
              <dd className="break-all">{info.site}</dd>
              <dt className="text-gray-600">{t("dg_timezone")}</dt>
              <dd>
                {info.timezone} · {info.language}
              </dd>
              {(info.connection || !info.online) && (
                <>
                  <dt className="text-gray-600">{t("dg_network")}</dt>
                  <dd>{[info.connection, info.online ? "" : t("dg_offline")].filter(Boolean).join(" · ")}</dd>
                </>
              )}
            </dl>
            <p className="mt-2 break-all font-mono text-[11px] text-gray-600">{info.userAgent}</p>
          </section>
        )}

        {done && (
          <div className="mt-5 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void send()}
              disabled={sendState === "sending" || sendState === "sent"}
              data-diagnose-send
              className="inline-flex h-9 items-center gap-1.5 rounded-md bg-foreground px-3 text-sm font-medium text-background hover:bg-foreground/90 disabled:opacity-60"
            >
              {sendState === "sending" ? (
                <Loader2 className="size-4 animate-spin" aria-hidden />
              ) : sendState === "sent" ? (
                <Check className="size-4" aria-hidden />
              ) : (
                <Send className="size-4" aria-hidden />
              )}
              {sendState === "sending" ? t("dg_sending") : sendState === "sent" ? t("dg_sent") : t("dg_send")}
            </button>
            <button
              type="button"
              onClick={copy}
              data-diagnose-copy
              className="inline-flex h-9 items-center gap-1.5 rounded-md border border-border px-3 text-sm hover:bg-muted"
            >
              {copied ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />}
              {copied ? t("dg_copied") : t("dg_copy")}
            </button>
            {(sendState === "failed" || sendState === "limit") && (
              <p role="alert" className="w-full text-sm text-red-700">
                {t(sendState === "limit" ? "dg_send_limit" : "dg_send_failed")}
              </p>
            )}
          </div>
        )}

        <div className="mt-6 space-y-1.5 text-xs leading-relaxed text-gray-600">
          <p>{t("dg_email_note")}</p>
          <p>
            {t("dg_share_link")} <span className="select-all font-mono text-gray-700">{info ? `https://${info.site}/diagnose` : ""}</span>
          </p>
        </div>
        </div>
      </main>
    </div>
  );
}
