"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Info, Mail, Trash2, UserRound } from "lucide-react";
import LanguageSwitcher from "@/components/LanguageSwitcher";
import { useT, type TranslationKey } from "@/lib/i18n";
import { appLarkSignIn, appSignInAvailable } from "@/lib/native/larkSignIn";
import { PLATFORM_ACCOUNT_URL } from "@/lib/platform";

// Another account the user's new sign-in belongs to (GET /api/account/merge)
interface MergeSummary {
  name: string;
  emails: string[];
  lark: boolean;
  meetings: number;
  termPacks: number;
  apiTokens: number;
  admin: boolean;
}

interface AccountView {
  name: string;
  role: string;
  logins: { kind: "email" | "lark"; value: string }[];
}

// One account, several ways to sign in (lib/accounts.ts): see them, add an
// email (a code proves it) or Lark (through the platform), remove one. Adding
// a sign-in that had its own account merges that account in. Opened from the
// user menu (desktop) and the settings (phone).
export default function AccountPage() {
  const t = useT();
  const [state, setState] = useState<{ account: AccountView | null; larkAvailable: boolean } | null>(null);
  const [email, setEmail] = useState("");
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  // A proven sign-in that has its own account: shown, merged only on yes
  const [merge, setMerge] = useState<{ token: string; summary: MergeSummary } | null>(null);

  // Back from linking Lark (/api/auth/sso/callback): ?linked=lark / ?error=…,
  // read once the account has loaded
  const [returned] = useState(() =>
    typeof window === "undefined" ? null : new URLSearchParams(window.location.search)
  );
  const returnHandled = useRef(false);
  const errorText = useCallback(
    (code?: string) => {
      const key = code ? (`acct_err_${code}` as TranslationKey) : null;
      const auth = code ? (`auth_${code}` as TranslationKey) : null;
      for (const k of [key, auth]) {
        if (!k) continue;
        const v = t(k);
        if (v && v !== k) return v;
      }
      return t("acct_err_generic");
    },
    [t]
  );

  const askMerge = useCallback(
    async (token: string) => {
      const r = await fetch(`/api/account/merge?token=${encodeURIComponent(token)}`, { cache: "no-store" }).catch(() => null);
      const d = await r?.json().catch(() => ({}));
      if (!r?.ok) return setMessage({ ok: false, text: errorText(d?.code ?? "merge_expired") });
      setMessage(null);
      setMerge({ token, summary: d.summary });
    },
    [errorText]
  );

  const load = useCallback(() => {
    fetch("/api/account", { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => {
        setState({ account: d.account ?? null, larkAvailable: !!d.larkAvailable });
        // The page's URL parameters are read once (a reload after a merge or a
        // link must not show them again)
        if (returned?.size && !returnHandled.current) {
          returnHandled.current = true;
          if (returned.get("merge")) void askMerge(returned.get("merge")!);
          else if (returned.get("linked")) setMessage({ ok: true, text: t(returned.get("merged") ? "acct_merged" : "acct_linked") });
          else if (returned.get("error")) setMessage({ ok: false, text: errorText(returned.get("error") ?? undefined) });
          window.history.replaceState(null, "", "/settings/account");
        }
      })
      .catch(() => setState({ account: null, larkAvailable: false }));
  }, [returned, t, errorText, askMerge]);
  useEffect(load, [load]);
  useEffect(() => {
    document.title = t("acct_title");
  }, [t]);

  const sendCode = async () => {
    setBusy(true);
    setMessage(null);
    const r = await fetch("/api/auth/send-code", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, purpose: "link" }),
    }).catch(() => null);
    setBusy(false);
    const d = await r?.json().catch(() => ({}));
    if (!r?.ok) return setMessage({ ok: false, text: errorText(d?.code) });
    setChallenge(d.challengeToken);
    setMessage({ ok: true, text: t("acct_code_sent", { email: email.trim().toLowerCase() }) });
  };

  const confirm = async () => {
    setBusy(true);
    const r = await fetch("/api/auth/verify-code", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, challengeToken: challenge }),
    }).catch(() => null);
    setBusy(false);
    const d = await r?.json().catch(() => ({}));
    if (!r?.ok) return setMessage({ ok: false, text: errorText(d?.code) });
    setChallenge(null);
    setCode("");
    setEmail("");
    if (d.mergeToken) return askMerge(d.mergeToken);
    setMessage({ ok: true, text: t(d.merged ? "acct_merged" : "acct_linked") });
    load();
  };

  const doMerge = async () => {
    if (!merge) return;
    setBusy(true);
    const r = await fetch("/api/account/merge", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: merge.token }),
    }).catch(() => null);
    setBusy(false);
    const d = await r?.json().catch(() => ({}));
    setMerge(null);
    if (!r?.ok) return setMessage({ ok: false, text: errorText(d?.code) });
    setMessage({ ok: true, text: t(d.merged ? "acct_merged" : "acct_linked") });
    load();
  };

  const remove = async (kind: string, value: string) => {
    if (!window.confirm(t("acct_remove_confirm"))) return;
    const r = await fetch("/api/account", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind, value }),
    }).catch(() => null);
    const d = await r?.json().catch(() => ({}));
    if (!r?.ok) return setMessage({ ok: false, text: errorText(d?.code) });
    setMessage(null);
    load();
  };

  const account = state?.account;
  const hasLark = !!account?.logins.some((l) => l.kind === "lark");
  const input = "h-9 rounded-md border border-input bg-background px-3 text-sm outline-none focus:border-ring";
  const button = "h-9 rounded-md bg-foreground px-3 text-sm font-medium text-background hover:bg-foreground/90 disabled:opacity-50";
  return (
    <div className="min-h-dvh bg-background">
      <header className="safe-top safe-x sticky top-0 z-10 border-b border-border bg-background">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-2 px-4 py-2">
          <Link href="/" className="inline-flex items-center gap-1 text-sm text-gray-700 hover:text-foreground">
            <ArrowLeft className="size-4" aria-hidden />
            {t("back_to_app")}
          </Link>
          <LanguageSwitcher />
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-6">
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <UserRound className="size-5" aria-hidden />
          {t("acct_title")}
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-gray-700">{t("acct_intro")}</p>
        {hasLark && (
          // Staff accounts: who may use this site is decided in AI Core
          <p className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-border bg-muted/50 px-3 py-2 text-sm text-gray-800" data-aicore-managed>
            <Info className="size-4 shrink-0 text-gray-600" aria-hidden />
            {t("aicore_managed")}
            <a href={PLATFORM_ACCOUNT_URL} target="_blank" rel="noopener" className="font-medium text-blue-700 underline-offset-2 hover:underline" data-aicore-account-link>
              {t("aicore_manage")} →
            </a>
          </p>
        )}
        {message && (
          <p role={message.ok ? "status" : "alert"} data-account-message className={`mt-4 text-sm ${message.ok ? "text-green-800" : "text-red-700"}`}>
            {message.text}
          </p>
        )}
        {state === null ? (
          <p className="mt-6 text-sm text-gray-600">{t("loading")}</p>
        ) : !account ? (
          <p className="mt-6 text-sm text-gray-700">{t("acct_none")}</p>
        ) : (
          <>
            {merge && (
              <section className="mt-4 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-gray-900" data-account-merge>
                <h2 className="font-semibold">{t("acct_merge_title")}</h2>
                <p className="mt-1">
                  <span className="font-medium">{merge.summary.name || merge.summary.emails[0]}</span>
                  {merge.summary.emails.length > 0 && <span className="ml-2 text-gray-700">{merge.summary.emails.join(" · ")}</span>}
                  {merge.summary.lark && <span className="ml-2 rounded bg-blue-50 px-1 text-xs text-blue-700">Lark</span>}
                </p>
                <p className="mt-1 text-gray-800" data-account-merge-holds>
                  {t("acct_merge_holds", {
                    meetings: String(merge.summary.meetings),
                    packs: String(merge.summary.termPacks),
                    tokens: String(merge.summary.apiTokens),
                  })}
                </p>
                {merge.summary.admin && <p className="mt-1 text-gray-800">{t("acct_merge_admin")}</p>}
                <p className="mt-2 leading-relaxed text-gray-800">{t("acct_merge_explain")}</p>
                <div className="mt-3 flex gap-2">
                  <button type="button" onClick={doMerge} disabled={busy} className={button} data-account-merge-confirm>
                    {t("acct_merge_confirm")}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMerge(null);
                      setMessage({ ok: true, text: t("acct_merge_cancelled") });
                    }}
                    className="h-9 rounded-md border border-input px-3 text-sm hover:bg-muted"
                    data-account-merge-cancel
                  >
                    {t("acct_merge_cancel")}
                  </button>
                </div>
              </section>
            )}
            <h2 className="mt-6 text-sm font-semibold text-gray-800">{t("acct_methods")}</h2>
            <ul className="mt-2 divide-y divide-border rounded-md border border-border" data-account-logins>
              {account.logins.map((l) => (
                <li key={`${l.kind}:${l.value}`} className="flex items-center gap-3 px-3 py-2" data-account-login={l.kind}>
                  {l.kind === "email" ? <Mail className="size-4 text-gray-600" aria-hidden /> : <span className="text-xs font-bold text-blue-700">L</span>}
                  <span className="min-w-0 flex-1 truncate text-sm">
                    {l.kind === "email" ? l.value : t("acct_lark")}
                    {l.kind === "email" && <span className="ml-2 text-xs text-gray-600">{t("acct_email")}</span>}
                  </span>
                  {account.logins.length > 1 && (
                    <button
                      type="button"
                      onClick={() => remove(l.kind, l.value)}
                      className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-gray-700 hover:bg-muted hover:text-red-700"
                    >
                      <Trash2 className="size-3.5" aria-hidden />
                      {t("acct_remove")}
                    </button>
                  )}
                </li>
              ))}
            </ul>

            <h2 className="mt-6 text-sm font-semibold text-gray-800">{t("acct_add_email")}</h2>
            {!challenge ? (
              <form
                className="mt-2 flex flex-wrap gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void sendCode();
                }}
              >
                <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" className={`${input} min-w-0 flex-1`} data-account-email />
                <button type="submit" disabled={busy || !email.trim()} className={button} data-account-send>
                  {t("acct_send_code")}
                </button>
              </form>
            ) : (
              <form
                className="mt-2 flex flex-wrap gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void confirm();
                }}
              >
                <input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} placeholder={t("acct_code_placeholder")} className={`${input} w-40`} data-account-code />
                <button type="submit" disabled={busy || code.trim().length < 6} className={button} data-account-confirm>
                  {t("acct_confirm")}
                </button>
              </form>
            )}

            {state.larkAvailable && !hasLark && (
              <>
                <h2 className="mt-6 text-sm font-semibold text-gray-800">{t("acct_add_lark")}</h2>
                <a
                  href="/api/auth/sso/start?link=1"
                  onClick={async (e) => {
                    // The app: Lark in the system sign-in browser (lib/native/larkSignIn.ts)
                    if (!appSignInAvailable()) return;
                    e.preventDefault();
                    await appLarkSignIn(true);
                  }}
                  className={`${button} mt-2 inline-flex items-center`}
                  data-account-link-lark
                >
                  {t("acct_add_lark")}
                </a>
              </>
            )}
          </>
        )}
      </main>
    </div>
  );
}
