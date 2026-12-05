"use client";

// Phone layout (< lg): one screen, one main button. A top bar (☰ for the
// sidebar, the meeting's languages, save status), the transcript, and a
// bottom bar that changes with the state: a big start button when there is
// nothing yet, stop while recording, continue / export / new meeting after.
// Everything else is one step away: 更多 (this meeting), the sidebar (new
// meeting, saved meetings, settings & account) and 会议设置 (languages).
// Desktop renders only `children` (the transcript panel).

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { useOfficialPacks } from "@/lib/useOfficialPacks";
import { useTermPacks } from "@/lib/useTermPacks";
import { AUTO_STOP_MIN } from "@/hooks/useAutoStop";
import { useRouter } from "next/navigation";
import {
  ChevronDown,
  ChevronLeft,
  Download,
  FilePlus,
  Loader2,
  Menu,
  Mic,
  MoreHorizontal,
  Pause,
  PictureInPicture2,
  Play,
  Square,
} from "lucide-react";
import SpeakerPanel from "@/components/sidebar/SpeakerPanel";
import { LiveSharePanel } from "@/components/LiveShareButton";
import { TermFixPanel, type TermFixProps } from "@/components/TermFix";
import { INDUSTRY_PRESETS, presetLabel } from "@/lib/contextTerms";
import { LOCALES, setLocale, useLocale, useT, type Locale, type TranslationKey } from "@/lib/i18n";
import { CAPTURE_DESC, CAPTURE_LABEL } from "@/lib/captureSource";
import type { BilingualEntry, CaptureSource, SpeakerInfo, SttProvider, TranslationEngine, TranslationMode } from "@/types/bilingual";
import { meetingLanguagesOf, type MeetingSettingsSetters } from "@/lib/phoneModes";
import { pipInApp, usePip } from "@/lib/native/pip";
import { useMeetingTopic } from "@/lib/useMeetingTopic";
import PipSettings from "./PipSettings";
import type { SaveStatus } from "@/hooks/useMeetingAutosave";
import MeetingSettings, { useMeetingSummary } from "./MeetingSettings";
import PhoneTerms from "./PhoneTerms";
import Drawer from "./Drawer";
import MeetingDetailView from "@/components/meetings/MeetingDetailView";
import FeedbackForm from "@/components/FeedbackForm";
import { BottomSheet, Choice, Row, SectionTitle, SideSheet, homeLanguage } from "./parts";


export interface PhoneChromeProps {
  children: ReactNode;
  // Presentation mode covers the screen: no edge swipe for the sidebar
  gesturesDisabled?: boolean;
  error: string | null;
  // Meeting
  translationMode: TranslationMode;
  languageA: string[];
  languageB: string;
  targetLangs: string[];
  setters: MeetingSettingsSetters;
  // Terms
  termsText: string;
  onTermsTextChange: (text: string) => void;
  selectedPresets: Set<string>;
  onSelectedPresetsChange: (presets: Set<string>) => void;
  customTerms: string[];
  onCustomTermsChange: (terms: string[]) => void;
  // Speakers
  speakers: Map<string, SpeakerInfo>;
  onRenameSpeaker: (speakerId: string, newLabel: string) => void;
  entries: BilingualEntry[];
  // Recording
  recordingState: "idle" | "connecting" | "recording";
  elapsedSeconds: number;
  // Pause / resume while recording (browser; absent in the app for now)
  paused?: boolean;
  onPause?: () => void;
  onResume?: () => void;
  onStart: () => void;
  onStop: () => void;
  onExport: () => void;
  onNewMeeting: () => void;
  onPresent: () => void;
  // Live caption sharing (group meetings and transcribe only)
  termFix?: TermFixProps;
  share: {
    sharing: boolean;
    starting: boolean;
    failing: boolean;
    viewerUrl: string | null;
    onStart: () => void;
    onStop: () => void;
  } | null;
  // Saved meetings
  save: {
    available: boolean;
    status: SaveStatus;
    meetingId: string | null;
    canArchive: boolean;
    archiveOn: boolean;
    onArchiveChange: (on: boolean) => void;
  };
  // Settings (applied when a recording starts)
  settings: {
    sttProvider: SttProvider;
    onSttProviderChange: (p: SttProvider) => void;
    r2t2Enabled: boolean;
    translationEngine: TranslationEngine;
    onTranslationEngineChange: (e: TranslationEngine) => void;
    t3poEnabled: boolean;
    audioProcessing: boolean;
    onAudioProcessingChange: (on: boolean) => void;
    autoStop: boolean;
    onAutoStopChange: (on: boolean) => void;
    captureSource?: CaptureSource; // iOS app, desktop browsers
    captureOptions?: CaptureSource[];
    onCaptureSourceChange?: (s: CaptureSource) => void;
  };
}

const noSubscribe = () => () => {};

type Sheet = null | "settings" | "more" | "terms" | "speakers" | "drawer" | "prefs" | "pip" | "termfix";

export default function PhoneChrome(props: PhoneChromeProps) {
  const t = useT();
  const { recordingState, entries } = props;
  const [sheet, setSheet] = useState<Sheet>(null);
  const [viewing, setViewing] = useState<string | null>(null); // meeting id open in the viewer
  const user = useUser();
  const pip = usePip();
  // App builds with floating captions (whether or not recording)
  const showPipSettings = useSyncExternalStore(noSubscribe, pipInApp, () => false);
  const isRecording = recordingState === "recording";
  const isConnecting = recordingState === "connecting";
  const busy = recordingState !== "idle";
  const hasEntries = entries.length > 0;
  // Nothing yet: the big start button takes the middle of the screen
  const empty = !hasEntries && !isRecording;

  const locale = useLocale();
  // The languages this meeting is in (AI-suggested terms default to them)
  const meetingLangs = useMemo(
    () => meetingLanguagesOf(props.translationMode, props.languageA, props.languageB, props.targetLangs, homeLanguage(locale)),
    [props.translationMode, props.languageA, props.languageB, props.targetLangs, locale]
  );

  const summary = useMeetingSummary(props.translationMode, props.languageA, props.languageB, props.targetLangs);
  const close = useCallback(() => setSheet(null), []);
  const open = (s: Sheet) => () => setSheet(s);

  // Selected packs by name: industry, own ("u:<id>") and official ("o:<id>")
  const ownPacks = useTermPacks().packs;
  const officialPacks = useOfficialPacks();
  const termsLabel = useMemo(() => {
    const names = Array.from(props.selectedPresets)
      .map((k) =>
        k.startsWith("u:")
          ? ownPacks.find((p) => `u:${p.id}` === k)?.name
          : k.startsWith("o:")
            ? officialPacks.find((p) => `o:${p.id}` === k)?.name
            : INDUSTRY_PRESETS[k] && presetLabel(k, INDUSTRY_PRESETS[k].label, t)
      )
      .filter(Boolean);
    if (props.customTerms.length > 0) names.push(`+${props.customTerms.length}`);
    return names.length ? names.join(" · ") : t("ph_terms_none");
  }, [props.selectedPresets, props.customTerms, ownPacks, officialPacks, t]);
  // The topic leads; the terms are its details
  const { topic } = useMeetingTopic();
  const topicLabel = topic.trim() || (props.selectedPresets.size + props.customTerms.length > 0 ? termsLabel : t("topic_none"));

  return (
    <>
      {/* Top bar */}
      <div className="shrink-0 lg:hidden">
        {props.error && (
          <div role="alert" className="bg-destructive/10 px-4 py-2 text-center text-sm text-destructive">
            {props.error}
          </div>
        )}
        <div className="flex items-center gap-2 px-2 py-1.5">
          <button
            type="button"
            aria-label={t("ph_menu")}
            onClick={open("drawer")}
            data-phone-menu
            className="grid size-10 shrink-0 place-items-center rounded-full text-foreground hover:bg-muted"
          >
            <Menu className="size-5" />
          </button>
          <button
            type="button"
            onClick={open("settings")}
            data-phone-languages
            className="mx-auto inline-flex min-w-0 max-w-[70%] items-center gap-1 rounded-full border border-border px-3.5 py-1.5 text-[15px] font-semibold text-foreground hover:bg-muted"
          >
            <span className="truncate">{summary}</span>
            <ChevronDown className="size-4 shrink-0 text-gray-600" aria-hidden />
          </button>
          <SaveDot save={props.save} />
        </div>
      </div>

      {/* Transcript (desktop: always; phone: once there is something) */}
      <div className={`flex min-h-0 flex-1 flex-col ${empty ? "max-lg:hidden" : ""}`}>{props.children}</div>

      {/* Phone, nothing yet: one big button */}
      {empty && (
        <div className="flex flex-1 flex-col items-center justify-center gap-5 px-6 lg:hidden" data-phone-idle>
          <button
            type="button"
            onClick={props.onStart}
            disabled={isConnecting}
            aria-label={t("start_recording")}
            data-phone-start
            className="grid size-28 place-items-center rounded-full bg-foreground text-background shadow-xl transition-transform active:scale-95 disabled:opacity-70"
          >
            {isConnecting ? <Loader2 className="size-10 animate-spin" /> : <Mic className="size-10" />}
          </button>
          <p className="text-lg font-semibold text-foreground">
            {isConnecting ? t("connecting") : t("ph_tap_start")}
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            <Chip onClick={open("terms")} active={!!topic.trim() || props.selectedPresets.size + props.customTerms.length > 0}>
              <span className="block max-w-[16rem] truncate">
                {t("meeting_topic")} · {topicLabel}
              </span>
            </Chip>
            {props.settings.captureSource && (
              <Chip onClick={open("prefs")} active={props.settings.captureSource !== "mic"}>
                {t("capture_source")} · {t(CAPTURE_LABEL[props.settings.captureSource])}
              </Chip>
            )}
          </div>
        </div>
      )}

      {/* Bottom bar */}
      {!empty && (
        <div className="shrink-0 border-t border-border bg-background px-4 pb-[max(0.75rem,var(--safe-bottom))] pt-3 lg:hidden">
          {busy ? (
            // Recording: stop in the middle, 更多 on the right
            <div className="grid grid-cols-3 items-center">
              {/* iOS app: floating captions over other apps */}
              {pip.available ? (
                <div className="flex justify-start">
                  <button
                    type="button"
                    onClick={pip.active ? pip.stop : pip.start}
                    aria-label={t("ph_pip_label")}
                    aria-pressed={pip.active}
                    data-phone-pip
                    className={`flex h-11 items-center gap-1.5 rounded-full px-3 text-sm font-medium ${
                      pip.active ? "bg-foreground text-background" : "bg-muted text-foreground"
                    }`}
                  >
                    <PictureInPicture2 className="size-4" aria-hidden />
                    {t("ph_pip")}
                  </button>
                </div>
              ) : isRecording && props.onPause && props.onResume ? (
                // Same round button as 更多 on the right; solid while paused
                <div className="flex justify-start">
                  <button
                    type="button"
                    onClick={props.paused ? props.onResume : props.onPause}
                    aria-pressed={!!props.paused}
                    data-pause-button
                    className="flex flex-col items-center gap-1 text-xs text-gray-700"
                  >
                    <span
                      className={`grid size-11 place-items-center rounded-full border ${
                        props.paused
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border bg-muted/60"
                      }`}
                    >
                      {props.paused ? <Play className="size-5" /> : <Pause className="size-5" />}
                    </span>
                    {t(props.paused ? "resume_recording" : "pause_recording")}
                  </button>
                </div>
              ) : (
                <span />
              )}
              <div className="flex flex-col items-center gap-1">
                <button
                  type="button"
                  onClick={props.onStop}
                  disabled={isConnecting}
                  aria-label={t("stop_recording")}
                  data-phone-stop
                  className="grid size-16 place-items-center rounded-full bg-red-600 text-white shadow-lg transition-transform active:scale-95 disabled:opacity-70"
                >
                  {isConnecting ? <Loader2 className="size-6 animate-spin" /> : <Square className="size-6 fill-current" />}
                </button>
                <span className="flex items-center gap-1.5 font-mono text-sm tabular-nums text-foreground">
                  <span
                    className={props.paused ? "size-2 rounded-full bg-muted-foreground" : "size-2 rounded-full bg-red-600 recording-pulse"}
                    aria-hidden
                  />
                  {formatElapsed(props.elapsedSeconds)}
                  {props.paused && <span className="sr-only">{t("paused")}</span>}
                </span>
              </div>
              <div className="flex justify-end">
                <IconButton label={t("ph_more")} onClick={open("more")}>
                  <MoreHorizontal className="size-5" />
                </IconButton>
              </div>
            </div>
          ) : (
            // Stopped: continue is the main action
            <div className="space-y-2">
              <button
                type="button"
                onClick={props.onStart}
                data-phone-continue
                className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-foreground text-base font-semibold text-background active:opacity-90"
              >
                <Mic className="size-5" />
                {t("ph_continue")}
              </button>
              <div className="grid grid-cols-3 gap-2">
                <SoftButton onClick={props.onExport} icon={<Download className="size-4" />}>
                  {t("ph_export_share")}
                </SoftButton>
                <SoftButton onClick={props.onNewMeeting} icon={<FilePlus className="size-4" />}>
                  {t("new_meeting")}
                </SoftButton>
                <SoftButton onClick={open("more")} icon={<MoreHorizontal className="size-4" />}>
                  {t("ph_more")}
                </SoftButton>
              </div>
            </div>
          )}
        </div>
      )}

      <MeetingSettings
        open={sheet === "settings"}
        onOpenChange={(o) => setSheet(o ? "settings" : null)}
        locked={busy}
        translationMode={props.translationMode}
        languageA={props.languageA}
        languageB={props.languageB}
        targetLangs={props.targetLangs}
        setters={props.setters}
      />

      <BottomSheet open={sheet === "pip"} onOpenChange={(o) => setSheet(o ? "pip" : null)} title={t("ph_pip_settings")}>
        <PipSettings />
      </BottomSheet>

      {/* 更多: things about this meeting */}
      <BottomSheet open={sheet === "more"} onOpenChange={(o) => setSheet(o ? "more" : null)} title={t("ph_this_meeting")}>
        <Row
          label={t("present")}
          description={t("ph_present_desc")}
          onClick={() => {
            close();
            props.onPresent();
          }}
        />
        <Row label={t("meeting_topic")} value={topicLabel} onClick={open("terms")} />
        {props.termFix && <Row label={t("fix_button")} onClick={open("termfix")} />}
        {showPipSettings && <Row label={t("ph_pip_settings")} onClick={open("pip")} />}
        <Row label={t("speakers")} value={t("ph_people", { n: props.speakers.size })} onClick={open("speakers")} disabled={props.speakers.size === 0} />
        {props.save.available && props.save.meetingId && (
          <Row label={t("ph_open_record")} onClick={() => { close(); setViewing(props.save.meetingId); }} />
        )}
        {props.save.canArchive && (
          <Row
            label={t("archive_audio")}
            chevron={false}
            onClick={() => {
              if (props.save.archiveOn) props.save.onArchiveChange(false);
              else if (window.confirm(t("archive_confirm"))) props.save.onArchiveChange(true);
            }}
            value={<Switch on={props.save.archiveOn} danger />}
          />
        )}
        <SectionTitle>{t("share_captions")}</SectionTitle>
        {props.share ? (
          <div className="pb-2 text-sm">
            <LiveSharePanel {...props.share} />
          </div>
        ) : (
          <p className="pb-2 text-sm text-gray-600">{t("ph_share_only")}</p>
        )}
      </BottomSheet>

      {props.termFix && (
        <BottomSheet open={sheet === "termfix"} onOpenChange={(o) => setSheet(o ? "termfix" : null)} title={t("fix_button")}>
          <div className="pb-4">
            <TermFixPanel {...props.termFix} />
          </div>
        </BottomSheet>
      )}

      <BottomSheet open={sheet === "terms"} onOpenChange={(o) => setSheet(o ? "terms" : null)} title={t("meeting_topic")} tall>
        <PhoneTerms
          onTermsTextChange={props.onTermsTextChange}
          selectedPresets={props.selectedPresets}
          onSelectedPresetsChange={props.onSelectedPresetsChange}
          customTerms={props.customTerms}
          onCustomTermsChange={props.onCustomTermsChange}
          isRecording={isRecording}
          meetingLanguages={meetingLangs}
        />
      </BottomSheet>

      <BottomSheet open={sheet === "speakers"} onOpenChange={(o) => setSheet(o ? "speakers" : null)} title={t("speakers")}>
        <div className="-mx-5">
          <SpeakerPanel speakers={props.speakers} entries={entries} onRenameSpeaker={props.onRenameSpeaker} />
        </div>
      </BottomSheet>

      <Drawer
        open={sheet === "drawer"}
        onOpenChange={(o) => setSheet(o ? "drawer" : null)}
        gesturesEnabled={sheet === null && !viewing && !props.gesturesDisabled}
        recording={busy}
        canSave={props.save.available}
        current={props.save.meetingId && (hasEntries || busy) ? { id: props.save.meetingId, summary } : null}
        userName={user?.name ?? ""}
        aiCore={!!user && (!!user.lark || user.role === "admin")}
        onNewMeeting={() => {
          close();
          props.onNewMeeting();
        }}
        onOpenMeeting={(id) => {
          close();
          setViewing(id);
        }}
        onBackToRecording={close}
        onSettings={open("prefs")}
      />

      <Preferences open={sheet === "prefs"} onOpenChange={(o) => setSheet(o ? "prefs" : null)} locked={busy} settings={props.settings} />

      {/* A saved meeting, inside the app, over the recording page (which
          keeps recording underneath) */}
      {viewing && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t("my_meetings")}
          className="fixed inset-0 z-40 overflow-y-auto overscroll-contain bg-background lg:hidden"
        >
          <MeetingDetailView id={viewing} inApp onBack={() => setViewing(null)} onDeleted={() => setViewing(null)} />
        </div>
      )}
    </>
  );
}

function formatElapsed(s: number) {
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function SaveDot({ save }: { save: PhoneChromeProps["save"] }) {
  const t = useT();
  if (!save.available || !save.meetingId || save.status === "off") return <span className="size-10 shrink-0" aria-hidden />;
  const [color, label] =
    save.status === "saving"
      ? ["bg-amber-500", t("ph_saving")]
      : save.status === "error"
        ? ["bg-red-600", t("ph_save_failed")]
        : ["bg-green-600", t("ph_saved")];
  return (
    <span className="flex w-10 shrink-0 items-center justify-end gap-1 text-[11px] text-gray-700" data-phone-save={save.status}>
      <span className={`size-1.5 rounded-full ${color}`} aria-hidden />
      <span className="whitespace-nowrap">{label}</span>
    </span>
  );
}

function Chip({ children, onClick, active }: { children: ReactNode; onClick: () => void; active?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`max-w-full truncate rounded-full px-3 py-1.5 text-sm ${
        active ? "bg-blue-50 text-blue-800" : "bg-muted text-gray-700"
      }`}
    >
      {children}
    </button>
  );
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="flex flex-col items-center gap-1 text-xs text-gray-700"
    >
      <span className="grid size-11 place-items-center rounded-full border border-border bg-muted/60">{children}</span>
      {label}
    </button>
  );
}

function SoftButton({ onClick, icon, children }: { onClick: () => void; icon: ReactNode; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex h-11 items-center justify-center gap-1.5 rounded-xl bg-muted px-2 text-sm text-foreground active:opacity-80"
    >
      {icon}
      <span className="truncate">{children}</span>
    </button>
  );
}

function Switch({ on, danger }: { on: boolean; danger?: boolean }) {
  return (
    <span
      role="switch"
      aria-checked={on}
      className={`relative inline-block h-6 w-10 shrink-0 rounded-full transition-colors ${on ? (danger ? "bg-red-600" : "bg-foreground") : "bg-gray-300"}`}
    >
      <span className={`absolute top-0.5 size-5 rounded-full bg-white shadow transition-all ${on ? "left-[18px]" : "left-0.5"}`} />
    </span>
  );
}

function useUser() {
  const [user, setUser] = useState<{ name: string; email: string; role: string; lark?: boolean } | null>(null);
  useEffect(() => {
    fetch("/api/auth/me")
      .then((r) => r.json())
      .then((d) => setUser(d.user ?? null))
      .catch(() => {});
  }, []);
  return user;
}

// --- Settings & account ---

const ENGINE_LABEL: Record<TranslationEngine, TranslationKey> = { llm: "tr_llm", clause: "tr_clause", t3po: "tr_t3po" };
const ENGINE_DESC: Record<TranslationEngine, TranslationKey> = {
  llm: "tr_llm_desc",
  clause: "tr_clause_desc",
  t3po: "tr_t3po_desc",
};

function Preferences({
  open,
  onOpenChange,
  locked,
  settings,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  locked: boolean;
  settings: PhoneChromeProps["settings"];
}) {
  const t = useT();
  const locale = useLocale();
  const router = useRouter();
  const user = useUser();
  const isAdmin = user?.role === "admin";
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const sttOptions = (["soniox", "r2t2"] as const).filter((v) => v !== "r2t2" || settings.r2t2Enabled);
  const engineOptions = (["llm", "clause", "t3po"] as const).filter((v) => v !== "t3po" || settings.t3poEnabled);

  const logout = async () => {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/login");
  };

  return (
    <SideSheet open={open} onOpenChange={onOpenChange} side="right" title={t("settings")} className="w-full sm:max-w-full">
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex items-center gap-1 px-2 py-2">
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="inline-flex items-center gap-0.5 rounded-md px-1 py-1 text-[15px] text-blue-700"
          >
            <ChevronLeft className="size-5" aria-hidden />
            {t("ph_back")}
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-[max(1.5rem,var(--safe-bottom))]">
          <h2 className="text-2xl font-bold">{t("settings")}</h2>
          {locked && <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">{t("settings_locked")}</p>}

          <SectionTitle>{t("ph_section_recording")}</SectionTitle>
          {settings.captureSource && settings.onCaptureSourceChange && (
            <Choice
              label={t("capture_source")}
              description={t(CAPTURE_DESC[settings.captureSource])}
              value={settings.captureSource}
              options={(settings.captureOptions ?? ["mic", "system"]).map((value) => ({ value, label: t(CAPTURE_LABEL[value]) }))}
              disabled={locked}
              onChange={settings.onCaptureSourceChange}
            />
          )}
          <Choice
            label={t("translation_engine")}
            description={t(ENGINE_DESC[settings.translationEngine])}
            value={settings.translationEngine}
            options={engineOptions.map((v) => ({ value: v, label: t(ENGINE_LABEL[v]) }))}
            disabled={locked}
            onChange={settings.onTranslationEngineChange}
          />
          {sttOptions.length > 1 && (
            <Choice
              label={t("stt_engine")}
              description={settings.sttProvider === "r2t2" ? t("stt_r2t2_desc") : t("stt_soniox_desc")}
              value={settings.sttProvider}
              options={sttOptions.map((v) => ({ value: v, label: v === "soniox" ? "Soniox" : "R2T2" }))}
              disabled={locked}
              onChange={settings.onSttProviderChange}
            />
          )}
          <Row
            label={t("audio_processing")}
            description={settings.audioProcessing ? t("audio_processing_on") : t("audio_processing_off")}
            chevron={false}
            disabled={locked}
            onClick={() => settings.onAudioProcessingChange(!settings.audioProcessing)}
            value={<Switch on={settings.audioProcessing} />}
          />
          <Row
            label={t("auto_stop")}
            description={settings.autoStop ? t("auto_stop_on", { min: AUTO_STOP_MIN }) : t("auto_stop_off")}
            chevron={false}
            onClick={() => settings.onAutoStopChange(!settings.autoStop)}
            value={<Switch on={settings.autoStop} />}
          />

          <SectionTitle>{t("ph_section_general")}</SectionTitle>
          <Choice
            label={t("ui_language")}
            value={locale}
            options={LOCALES.map((l) => ({ value: l.code, label: l.label }))}
            onChange={(v) => setLocale(v as Locale)}
          />
          {user?.role !== "guest" && <Row label={t("fb_title")} onClick={() => setFeedbackOpen(true)} />}
          {/* Leaves the page: not while recording (the check would also compete for the network) */}
          {!locked && <Row label={t("dg_menu")} onClick={() => router.push("/diagnose")} />}

          <SectionTitle>{t("ph_section_account")}</SectionTitle>
          {user && <Row label={user.name} description={user.email.toLowerCase() !== user.name.toLowerCase() ? user.email : undefined} />}
          {user && user.role !== "guest" && <Row label={t("acct_title")} onClick={() => router.push("/settings/account")} />}
          {user && user.role !== "guest" && <Row label={t("api_tokens")} onClick={() => router.push("/settings/api")} />}
          {isAdmin && <Row label={t("admin_panel")} onClick={() => router.push("/admin")} />}
          <Row label={t("logout")} danger chevron={false} onClick={logout} />
        </div>
      </div>
      {/* Inside the settings sheet, so closing it returns to settings */}
      <BottomSheet open={feedbackOpen} onOpenChange={setFeedbackOpen} title={t("fb_title")}>
        <FeedbackForm topic="general" />
      </BottomSheet>
    </SideSheet>
  );
}

