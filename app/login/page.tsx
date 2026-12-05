"use client";

import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Loader2, Mail, KeyRound, Shield, Users, LogIn } from "lucide-react";
import { useT, type TranslationKey } from "@/lib/i18n";
import LanguageSwitcher from "@/components/LanguageSwitcher";
import { appLarkSignIn } from "@/lib/native/larkSignIn";

// Server error codes (/api/auth/*) → message in the interface language
const AUTH_CODES = [
  "email_required", "email_not_allowed", "code_required", "code_expired", "code_wrong",
  "meeting_code_required", "meeting_invalid", "meeting_expired", "send_failed", "server_error", "too_many",
];

type Stage = "email" | "code" | "meeting";

// From mainland China a connection to our server sometimes stalls (TLS
// handshake timeouts, ~1 in 10 in Globalping probes, 2026-12-03) and a
// plain fetch would spin for minutes. Each try gives up after 8 s and a
// failed connection is tried again — a second try nearly always gets
// through; after 3 tries (≤ ~25 s) the page says it can't reach the server.
// Only network failures are retried: any HTTP answer, error or not, means
// the server got the request.
const TRY_TIMEOUT_MS = 8000;
const TRIES = 3;

// onRetry: told before every extra try (a resent code means a new email)
async function postJson(url: string, body: unknown, onRetry?: (attempt: number) => void): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= TRIES; attempt++) {
    if (attempt > 1) {
      onRetry?.(attempt);
      await new Promise((r) => setTimeout(r, 500));
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TRY_TIMEOUT_MS);
    try {
      return await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
    } catch (e) {
      lastError = e;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}

export default function LoginPage() {
  const t = useT();
  const authError = (data: { code?: string; error?: string }, fallback: TranslationKey) =>
    data.code && AUTH_CODES.includes(data.code)
      ? t(`auth_${data.code}` as TranslationKey)
      : data.error || t(fallback);
  const [stage, setStage] = useState<Stage>("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [meetingCode, setMeetingCode] = useState("");
  const [challengeToken, setChallengeToken] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  // The last request got no answer: point at the connection check
  const [unreachable, setUnreachable] = useState(false);
  // Shown while a request is being tried again
  const [retrying, setRetrying] = useState(false);
  // send-code was tried more than once: an earlier try may also have sent
  // an email, and only the latest code works (each send makes a new one)
  const [multiSend, setMultiSend] = useState(false);
  const onRetry = () => setRetrying(true);
  // 用 Lark 登录 (staff, through the platform; lib/larkSso.ts) when set up
  const [larkAvailable, setLarkAvailable] = useState(false);
  // Why a Lark sign-in came back here (?sso=…): translated at render time, as
  // the interface language is only known after hydration
  const [ssoError, setSsoError] = useState<"unavailable" | "expired" | "invalid" | null>(null);
  useEffect(() => {
    fetch("/api/auth/sso/config")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setLarkAvailable(!!d?.available))
      .catch(() => {});
    // Back from a failed Lark sign-in: ?sso=<reason>
    const sso = new URLSearchParams(window.location.search).get("sso");
    if (sso === "unavailable" || sso === "expired" || sso === "invalid") setSsoError(sso);
  }, []);

  const handleJoinMeeting = async () => {
    setError("");
    setUnreachable(false);
    setLoading(true);
    try {
      const res = await postJson("/api/auth/join-meeting", { code: meetingCode.trim() }, onRetry);
      const data = await res.json();
      if (!res.ok) {
        setError(authError(data, "login_join_failed"));
        return;
      }
      window.location.href = "/";
    } catch {
      setError(t("login_unreachable"));
      setUnreachable(true);
    } finally {
      setLoading(false);
      setRetrying(false);
    }
  };

  const handleSendCode = async () => {
    setError("");
    setUnreachable(false);
    setSsoError(null);
    setLoading(true);
    try {
      setMultiSend(false);
      const res = await postJson("/api/auth/send-code", { email: email.trim() }, () => {
        onRetry();
        setMultiSend(true);
      });
      const data = await res.json();
      if (!res.ok) {
        setError(authError(data, "login_send_failed"));
        return;
      }
      setChallengeToken(data.challengeToken);
      setStage("code");
    } catch {
      setError(t("login_unreachable"));
      setUnreachable(true);
    } finally {
      setLoading(false);
      setRetrying(false);
    }
  };

  const handleVerifyCode = async () => {
    setError("");
    setUnreachable(false);
    setLoading(true);
    try {
      const res = await postJson("/api/auth/verify-code", { code: code.trim(), challengeToken }, onRetry);
      const data = await res.json();
      if (!res.ok) {
        setError(authError(data, "login_verify_failed"));
        return;
      }
      window.location.href = "/";
    } catch {
      setError(t("login_unreachable"));
      setUnreachable(true);
    } finally {
      setLoading(false);
      setRetrying(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !loading) {
      if (stage === "email" && email.trim()) handleSendCode();
      if (stage === "code" && code.trim()) handleVerifyCode();
      if (stage === "meeting" && meetingCode.trim()) handleJoinMeeting();
    }
  };

  return (
    <div className="safe-top relative flex min-h-screen items-center justify-center bg-background pl-[max(1rem,var(--safe-left))] pr-[max(1rem,var(--safe-right))]">
      <LanguageSwitcher className="absolute right-4 top-4" />
      <div className="w-full max-w-sm space-y-6">
        <div className="text-center space-y-2">
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            {t("login_title")}
          </h1>
          <p className="text-sm text-muted-foreground">
            {stage === "email" && t("login_email_prompt")}
            {stage === "code" && t("login_code_sent", { email })}
            {stage === "meeting" && t("login_meeting_prompt")}
          </p>
        </div>

        <div className="space-y-4" onKeyDown={handleKeyDown}>
          {stage === "email" && (
            <>
              {larkAvailable && (
                <>
                  <Button
                    onClick={async () => {
                      // The app: Lark in the system sign-in browser (lib/native/larkSignIn.ts)
                      if (!(await appLarkSignIn())) window.location.href = "/api/auth/sso/start";
                    }}
                    className="w-full"
                    data-lark-login
                  >
                    <LogIn className="size-4 mr-2" />
                    {t("login_lark")}
                  </Button>
                  <p className="pt-2 text-center text-xs text-muted-foreground">{t("login_external")}</p>
                </>
              )}
              <div className="relative">
                <Mail className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
                <Input
                  type="email"
                  placeholder="your@email.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="pl-10"
                  autoFocus={!larkAvailable}
                  disabled={loading}
                />
              </div>
              <Button
                onClick={handleSendCode}
                disabled={!email.trim() || loading}
                variant={larkAvailable ? "secondary" : "default"}
                className="w-full"
              >
                {loading ? (
                  <Loader2 className="size-4 animate-spin mr-2" />
                ) : null}
                {t("login_send_code")}
              </Button>
              <Button
                variant="outline"
                onClick={() => {
                  setStage("meeting");
                  setError("");
                }}
                className="w-full"
              >
                <Users className="size-4 mr-2" />
                {t("login_join_temp_meeting")}
              </Button>
            </>
          )}
          {stage === "code" && (
            <>
              <div className="relative">
                <KeyRound className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
                <Input
                  type="text"
                  inputMode="numeric"
                  placeholder={t("login_code_placeholder")}
                  value={code}
                  onChange={(e) =>
                    setCode(e.target.value.replace(/\D/g, "").slice(0, 6))
                  }
                  className="pl-10 text-center text-lg tracking-[0.5em] font-mono"
                  autoFocus
                  disabled={loading}
                />
              </div>
              <Button
                onClick={handleVerifyCode}
                disabled={code.length !== 6 || loading}
                className="w-full"
              >
                {loading ? (
                  <Loader2 className="size-4 animate-spin mr-2" />
                ) : null}
                {t("login_submit")}
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  setStage("email");
                  setCode("");
                  setError("");
                }}
                className="w-full"
                disabled={loading}
              >
                {t("login_change_email")}
              </Button>
            </>
          )}
          {stage === "meeting" && (
            <>
              <div className="relative">
                <Users className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
                <Input
                  type="text"
                  placeholder={t("login_meeting_code_placeholder")}
                  value={meetingCode}
                  onChange={(e) =>
                    setMeetingCode(
                      e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6)
                    )
                  }
                  className="pl-10 text-center text-lg tracking-[0.5em] font-mono"
                  autoFocus
                  disabled={loading}
                />
              </div>
              <Button
                onClick={handleJoinMeeting}
                disabled={meetingCode.length !== 6 || loading}
                className="w-full"
              >
                {loading ? (
                  <Loader2 className="size-4 animate-spin mr-2" />
                ) : null}
                {t("login_join_meeting")}
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  setStage("email");
                  setMeetingCode("");
                  setError("");
                }}
                className="w-full"
                disabled={loading}
              >
                {t("login_back")}
              </Button>
            </>
          )}
        </div>

        {loading && retrying && (
          <p data-login-retrying className="text-center text-sm text-muted-foreground">{t("login_retrying")}</p>
        )}
        {stage === "code" && multiSend && (
          <p data-login-multi-send className="text-center text-sm text-muted-foreground">{t("login_latest_code")}</p>
        )}

        {(error || ssoError) && (
          <p role="alert" data-login-error className="text-center text-sm text-destructive">{error || t(`sso_${ssoError!}`)}</p>
        )}

        {/* No code / no answer: most often the network (the connection
            check is public, no login needed) */}
        {(stage === "code" || unreachable) && (
          <p className="text-center text-sm">
            <a
              href="/diagnose"
              data-login-diagnose
              className={unreachable ? "font-medium text-foreground underline underline-offset-4" : "text-muted-foreground underline underline-offset-4 hover:text-foreground"}
            >
              {t("login_check_network")}
            </a>
          </p>
        )}

        <div className="pt-2 border-t border-border">
          <Button
            variant="outline"
            onClick={() => (window.location.href = "/admin/login")}
            className="w-full"
          >
            <Shield className="size-4 mr-2" />
            Admin Login
          </Button>
        </div>
      </div>
    </div>
  );
}
