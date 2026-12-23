"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useOfficialPacks } from "@/lib/useOfficialPacks";
import { useAutoStop } from "@/hooks/useAutoStop";
import AutoStopNotice from "@/components/AutoStopNotice";
import { useSonioxTranscription, defaultSpeakerLabel } from "@/hooks/useSonioxTranscription";
import { useSpeakerManager, speakerDisplayName } from "@/hooks/useSpeakerManager";
import { useLiveShare } from "@/hooks/useLiveShare";
import { useMeetingAutosave } from "@/hooks/useMeetingAutosave";
import { useMeetingRecorder } from "@/hooks/useMeetingRecorder";
import { triggerBilingualDownload } from "@/lib/exportBilingual";
import { useStoredState } from "@/lib/useStoredState";
import { combineTerms, INDUSTRY_PRESETS, selectedPackTopics } from "@/lib/contextTerms";
import { useMeetingTopic } from "@/lib/useMeetingTopic";
import { useTermPacks } from "@/lib/useTermPacks";
import type { SttProvider, TranslationEngine, TranslationMode } from "@/types/bilingual";
import { useCaptureSource } from "@/lib/useCaptureSource";
import { useFabStyle } from "@/lib/useFabStyle";
import { applyFixes, containsTerm, fixTranslations, isTermFixList, MAX_FIXES, type TermFix } from "@/lib/termFixes";
import TermFixButton, { type TermFixProps } from "@/components/TermFix";
import { TooltipProvider } from "@/components/ui/tooltip";
import { t } from "@/lib/i18n";
import Sidebar, { isSidebarShortcut } from "@/components/Sidebar";
import StatusBar from "@/components/StatusBar";
import TranscriptPanel from "@/components/TranscriptPanel";
import PresentationPanel from "@/components/PresentationPanel";
import PresentationMode, { usePresentationMode } from "@/components/PresentationMode";
import CaptionOverlay from "@/components/captions/CaptionOverlay";
import CaptionWindowButton from "@/components/captions/CaptionWindowButton";
import { useCaptionWindow } from "@/lib/captionWindow";
import LiveShareButton from "@/components/LiveShareButton";
import MeetingSaveControls from "@/components/MeetingSaveControls";
import PhoneChrome from "@/components/phone/PhoneChrome";
import DesktopTopBar from "@/components/desktop/DesktopTopBar";
import DesktopFloatingBar from "@/components/desktop/DesktopFloatingBar";

export type DesktopLayout = "sidebar" | "topbar" | "floating";

const AUDIO_PROCESSING_KEY = "audioProcessing";

function readAudioProcessing(): boolean {
  try {
    return localStorage.getItem(AUDIO_PROCESSING_KEY) !== "off";
  } catch {
    return true;
  }
}

// Re-read on changes from this tab (custom event) or other tabs ("storage")
function subscribeAudioProcessing(onChange: () => void) {
  window.addEventListener(AUDIO_PROCESSING_KEY, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(AUDIO_PROCESSING_KEY, onChange);
    window.removeEventListener("storage", onChange);
  };
}

// Auto stop after minutes without speech: on unless switched off
const AUTO_STOP_KEY = "autoStop";

function readAutoStop(): boolean {
  try {
    return localStorage.getItem(AUTO_STOP_KEY) !== "off";
  } catch {
    return true;
  }
}

function subscribeAutoStop(onChange: () => void) {
  window.addEventListener(AUTO_STOP_KEY, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(AUTO_STOP_KEY, onChange);
    window.removeEventListener("storage", onChange);
  };
}


// Meeting settings, remembered across reloads (useStoredState)
const DEFAULT_LANGUAGE_A = ["*"];
// Multilingual mode: one column per language. Chinese + English by default
// — with English alone, nothing was ever translated into Chinese
const DEFAULT_TARGET_LANGS = ["zh", "en"];
const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "string");
const isString = (v: unknown): v is string => typeof v === "string" && v.length > 0;
// Terms (possibly none): selected preset keys and custom terms
const NO_TERMS: string[] = [];
const NO_FIXES: TermFix[] = [];
const isBoolean = (v: unknown): v is boolean => typeof v === "boolean";
// Sharing in transcribe mode: no translated columns
const NO_LANGS: string[] = [];
const isTermList = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string");
const isTranslationMode = (v: unknown): v is TranslationMode =>
  v === "two_way" || v === "one_way" || v === "presentation" || v === "transcribe";

export default function Home() {
  const [languageA, setLanguageA] = useStoredState("languageA", DEFAULT_LANGUAGE_A, isStringArray);
  const [languageB, setLanguageB] = useStoredState("languageB", "en", isString);
  const [termsText, setTermsText] = useState("");
  // Terms survive a reload too (stored as arrays; the panel works with a Set)
  const [presetKeys, setPresetKeys] = useStoredState("termPresets", NO_TERMS, isTermList);
  const [customTerms, setCustomTerms] = useStoredState("customTerms", NO_TERMS, isTermList);
  // The user's own term packs (saved AI suggestions)
  const termPacks = useTermPacks();
  const officialPacks = useOfficialPacks();
  const meetingTopic = useMeetingTopic();
  // The topic the current recording runs under (shown over the transcript)
  const [activeTopic, setActiveTopic] = useState("");
  const selectedPresets = useMemo(
    // Industry packs, the user's own packs ("u:<id>") and official ones
    // ("o:<id>"); a deleted or disabled pack is skipped by combineTerms
    () => new Set(presetKeys.filter((k) => k in INDUSTRY_PRESETS || k.startsWith("u:") || k.startsWith("o:"))),
    [presetKeys]
  );
  const setSelectedPresets = useCallback(
    (presets: Set<string>) => setPresetKeys(Array.from(presets)),
    [setPresetKeys]
  );
  const [translationMode, setTranslationMode] = useStoredState<TranslationMode>(
    "translationMode",
    "two_way",
    isTranslationMode
  );
  const [targetLangs, setTargetLangs] = useStoredState("targetLangs", DEFAULT_TARGET_LANGS, isStringArray);
  const [desktopLayout, setDesktopLayout] = useState<DesktopLayout>("sidebar");
  const [sttProvider, setSttProvider] = useState<SttProvider>("soniox");
  const [r2t2Enabled, setR2t2Enabled] = useState(false);
  const [translationEngine, setTranslationEngine] = useState<TranslationEngine>("llm");
  const [t3poEnabled, setT3poEnabled] = useState(false);
  // Browser noise suppression etc. On by default (owner's choice,
  // 2026-10-12); switching it off gives raw audio. Stored in localStorage.
  const audioProcessing = useSyncExternalStore(
    subscribeAudioProcessing,
    readAudioProcessing,
    () => true
  );

  const autoStop = useSyncExternalStore(subscribeAutoStop, readAutoStop, () => true);

  // 收音来源: iOS app — what the phone plays (Zoom, WeChat…) + the mic;
  // desktop browsers — an online meeting in another tab (Google Meet…) + the mic
  const { options: captureOptions, source: captureSource, setSource: setCaptureSource } = useCaptureSource();

  // Sidebar layout: the sidebar can be collapsed (the floating toolbar then
  // keeps record / export / terms at hand); remembered per browser
  const [sidebarCollapsed, setSidebarCollapsed] = useStoredState<boolean>(
    "sidebarCollapsed",
    false,
    (v): v is boolean => typeof v === "boolean"
  );
  // The collapsed sidebar's round button: shown / faded / hidden (Advanced settings)
  const [fabStyle] = useFabStyle();
  const toggleSidebar = useCallback(() => setSidebarCollapsed(!sidebarCollapsed), [sidebarCollapsed, setSidebarCollapsed]);
  useEffect(() => {
    if (desktopLayout !== "sidebar") return;
    const onKey = (e: KeyboardEvent) => {
      if (!isSidebarShortcut(e)) return;
      e.preventDefault();
      toggleSidebar();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [desktopLayout, toggleSidebar]);

  useEffect(() => {
    const saved = localStorage.getItem("desktopLayout");
    if (saved === "sidebar" || saved === "topbar" || saved === "floating") {
      setDesktopLayout(saved);
    }
  }, []);

  // R2T2 is only selectable when the server has a self-hosted endpoint configured
  useEffect(() => {
    fetch("/api/r2t2-config")
      .then((r) => r.json())
      .then((d) => {
        const enabled = !!d.enabled;
        setR2t2Enabled(enabled);
        if (enabled && localStorage.getItem("sttProvider") === "r2t2") {
          setSttProvider("r2t2");
        }
      })
      .catch(() => {});
  }, []);

  // Restore the translation mode; T3PO only when its server is configured
  useEffect(() => {
    fetch("/api/simul")
      .then((r) => r.json())
      .catch(() => ({ enabled: false }))
      .then((d) => {
        const enabled = !!d.enabled;
        setT3poEnabled(enabled);
        let saved: string | null = null;
        try {
          saved = localStorage.getItem("translationEngine");
        } catch {
          // storage unavailable
        }
        if (saved === "clause" || (saved === "t3po" && enabled)) setTranslationEngine(saved);
      });
  }, []);

  const handleTranslationEngineChange = useCallback((engine: TranslationEngine) => {
    setTranslationEngine(engine);
    try {
      localStorage.setItem("translationEngine", engine);
    } catch {
      // storage unavailable: the choice just won't stick
    }
  }, []);

  const handleAutoStopChange = useCallback((on: boolean) => {
    try {
      localStorage.setItem(AUTO_STOP_KEY, on ? "on" : "off");
    } catch {
      // storage unavailable: the toggle just won't stick
    }
    window.dispatchEvent(new Event(AUTO_STOP_KEY));
  }, []);

  const handleAudioProcessingChange = useCallback((on: boolean) => {
    try {
      localStorage.setItem(AUDIO_PROCESSING_KEY, on ? "on" : "off");
    } catch {
      // storage unavailable: the toggle just won't stick
    }
    window.dispatchEvent(new Event(AUDIO_PROCESSING_KEY));
  }, []);

  const handleSttProviderChange = useCallback((provider: SttProvider) => {
    setSttProvider(provider);
    localStorage.setItem("sttProvider", provider);
  }, []);

  const handleDesktopLayoutChange = useCallback((layout: DesktopLayout) => {
    setDesktopLayout(layout);
    localStorage.setItem("desktopLayout", layout);
  }, []);

  const {
    entries,
    currentInterim,
    recordingState,
    error,
    elapsedSeconds,
    audioAnalyser,
    mediaStream,
    getTranscriptTimeMs,
    start,
    stop,
    paused,
    canPause,
    pause,
    resume,
    clearEntries,
    reassignSpeaker,
    mergeSpeaker,
    setLiveTerms,
    setTermFixes,
    reviseEntries,
  } = useSonioxTranscription();
  // Pause / resume (mute yourself) — the same props for every layout
  const pauseProps = canPause ? { paused, onPause: pause, onResume: resume } : {};

  // 现场修正: terms and corrections added during a meeting. Translation uses
  // them at once (the recording's terms follow the selection); the engine's
  // context only at the next start. Corrections are remembered per device.
  const [termFixes, setStoredTermFixes] = useStoredState<TermFix[]>("termFixes", NO_FIXES, isTermFixList);
  useEffect(() => setTermFixes(termFixes), [termFixes, setTermFixes]);
  const liveTerms = useMemo(
    () => combineTerms(selectedPresets, customTerms, termPacks.packs, officialPacks),
    [selectedPresets, customTerms, termPacks.packs, officialPacks]
  );
  useEffect(() => setLiveTerms(liveTerms), [liveTerms, setLiveTerms]);
  // Adds a term to the device's own terms (and to the recording's at once)
  const addCustomTerm = useCallback(
    (term: string) => {
      if (customTerms.includes(term)) return;
      const next = [...customTerms, term];
      setCustomTerms(next);
      setLiveTerms(combineTerms(selectedPresets, next, termPacks.packs, officialPacks));
    },
    [customTerms, setCustomTerms, setLiveTerms, selectedPresets, termPacks.packs, officialPacks]
  );
  const termFix: TermFixProps = {
    fixes: termFixes,
    recording: recordingState !== "idle",
    countTerm: (term) => entries.filter((e) => e.isFinal && containsTerm(e.originalText, term)).length,
    countFix: (fix) =>
      fix.scope === "translation"
        ? entries.filter((e) => JSON.stringify(fixTranslations(e, [fix])) !== JSON.stringify(e)).length
        : entries.filter((e) => e.isFinal && applyFixes(e.originalText, [fix]) !== e.originalText).length,
    onAddTerm: (term, revise) => {
      addCustomTerm(term);
      return revise ? reviseEntries(null, term) : 0;
    },
    onAddFix: (fix, revise) => {
      const next = [...termFixes.filter((f) => f.from !== fix.from || f.scope !== fix.scope), fix].slice(-MAX_FIXES);
      setStoredTermFixes(next);
      setTermFixes(next);
      // A misheard word: the right one also becomes a term (recognition, next start)
      if (fix.scope !== "translation") addCustomTerm(fix.to);
      return revise ? reviseEntries(fix, null) : 0;
    },
    onRemoveFix: (index) => setStoredTermFixes(termFixes.filter((_, i) => i !== index)),
  };

  const { speakers, registerSpeaker, renameSpeaker, removeSpeaker, clearSpeakers } =
    useSpeakerManager();

  // Auto-register speakers from entries (distinct IDs only — entries change
  // on every token update)
  const speakerIds = useMemo(
    () => Array.from(new Set(entries.map((e) => e.speaker))).join(","),
    [entries]
  );
  useEffect(() => {
    if (!speakerIds) return;
    for (const id of speakerIds.split(",")) registerSpeaker(id, defaultSpeakerLabel(id));
  }, [speakerIds, registerSpeaker]);
  // A speaker added by hand (one sentence moved to a new speaker) goes away
  // once none of its sentences is left, e.g. the sentence was moved back
  useEffect(() => {
    const present = new Set(speakerIds.split(","));
    for (const id of speakers.keys()) {
      if (/:new\d+$/.test(id) && !present.has(id)) removeSpeaker(id);
    }
  }, [speakerIds, speakers, removeSpeaker]);

  const handleStart = useCallback(() => {
    // From the stored selection itself, so it doesn't depend on the terms
    // panel being mounted
    const terms = combineTerms(selectedPresets, customTerms, termPacks.packs, officialPacks);
    meetingTopic.remember(meetingTopic.topic);
    setActiveTopic(meetingTopic.topic.trim());
    // Stopping and starting again continues the same transcript; only
    // 新会议 (handleNewMeeting) clears it
    start({
      provider: sttProvider === "r2t2" && r2t2Enabled ? "r2t2" : "soniox",
      audioProcessing,
      captureSource,
      translationEngine: translationEngine === "t3po" && !t3poEnabled ? "llm" : translationEngine,
      languageA,
      languageB,
      contextTerms: terms,
      meetingTopic: meetingTopic.topic.trim() || undefined,
      contextTopics: selectedPackTopics(selectedPresets, termPacks.packs, officialPacks),
      translationMode,
      ...(translationMode === "presentation" ? { targetLangs } : {}),
    });
  }, [
    languageA,
    languageB,
    selectedPresets,
    customTerms,
    termPacks.packs,
    officialPacks,
    meetingTopic,
    translationMode,
    targetLangs,
    sttProvider,
    r2t2Enabled,
    audioProcessing,
    captureSource,
    translationEngine,
    t3poEnabled,
    start,
  ]);

  const handleStop = useCallback(() => {
    stop();
  }, [stop]);

  // Auto stop after AUTO_STOP_MIN minutes without new text; afterwards a
  // reminder when someone speaks (browser only)
  const lastEntry = entries[entries.length - 1];
  const autoStopper = useAutoStop({
    enabled: autoStop,
    recording: recordingState === "recording",
    paused,
    activity: `${entries.length}|${lastEntry?.originalText.length ?? 0}|${currentInterim}`,
    canListen: canPause,
    onAutoStop: stop,
  });

  // Live caption sharing: multilingual mode (viewers pick from its
  // columns) and transcribe only (the original alone). Leaving those modes
  // ends the share.
  const shareable = translationMode === "presentation" || translationMode === "transcribe";
  const liveShare = useLiveShare({
    entries,
    speakers,
    targetLangs: translationMode === "presentation" ? targetLangs : NO_LANGS,
    languageA,
    recording: recordingState === "recording",
  });
  const { sharing: liveSharing, stop: stopLiveShare } = liveShare;
  useEffect(() => {
    if (liveSharing && !shareable) stopLiveShare();
  }, [liveSharing, shareable, stopLiveShare]);

  // Saved meetings: the text is saved automatically once a recording
  // starts; the audio only when switched on for this meeting (off by
  // default, and off again for the next meeting)
  const meetingSettings = useMemo(
    () => ({ translationMode, languageA, languageB, targetLangs, topic: meetingTopic.topic.trim() || undefined }),
    [translationMode, languageA, languageB, targetLangs, meetingTopic.topic]
  );
  const autosave = useMeetingAutosave({
    entries,
    speakers,
    settings: meetingSettings,
    recording: recordingState === "recording",
  });
  // The audio switch remembers the last choice on this device (owner's call
  // 2026-11-25: archive every meeting, so the audio is there afterwards):
  // switched on once (with the consent prompt), every meeting starts with it on
  const [archiveOn, setArchiveOn] = useStoredState<boolean>("archiveAudio", false, isBoolean);
  const recorder = useMeetingRecorder({
    meetingId: autosave.meetingId,
    stream: mediaStream,
    enabled: archiveOn,
    mode: autosave.recordingsMode,
    getTranscriptTimeMs,
    paused,
  });

  // Projector view of the same state (button in the status bar, or F);
  // recording carries on across entering and leaving it
  const presentation = usePresentationMode();
  // 悬浮字幕: the latest captions in an always-on-top window over the
  // meeting app (Document PiP / the Electron overlay), same live state
  const captionWindow = useCaptionWindow(t("caption_window"));
  const captionToggle = captionWindow.supported
    ? { open: !!captionWindow.win, onToggle: captionWindow.toggle }
    : undefined;

  // With the names the user sees: the given name, or the default one in
  // the current interface language ("说话人 1"), not the engine's "Speaker N"
  const handleExport = useCallback(() => {
    triggerBilingualDownload(
      entries.map((e) => ({
        ...e,
        speakerLabel: speakerDisplayName(e.speaker, speakers.get(e.speaker)?.label ?? e.speakerLabel, t),
      }))
    );
  }, [entries, speakers]);

  // Clears the whole transcript, so ask first (every layout's 新会议
  // button ends up here)
  const handleNewMeeting = useCallback(() => {
    if (entries.length > 0 && !window.confirm(t("confirm_new_meeting"))) return;
    clearEntries();
    clearSpeakers();
  }, [entries.length, clearEntries, clearSpeakers]);

  const handleLanguageAChange = useCallback(
    (codes: string[]) => {
      if (recordingState === "recording") {
        const confirmed = window.confirm(
          t("confirm_language_change")
        );
        if (!confirmed) return;
        stop();
      }
      setLanguageA(codes);
    },
    [recordingState, stop, setLanguageA]
  );

  const handleTargetLangsChange = useCallback(
    (codes: string[]) => {
      if (recordingState === "recording") {
        const confirmed = window.confirm(
          t("confirm_language_change")
        );
        if (!confirmed) return;
        stop();
      }
      setTargetLangs(codes);
    },
    [recordingState, stop, setTargetLangs]
  );

  const handleLanguageBChange = useCallback(
    (code: string) => {
      if (recordingState === "recording") {
        const confirmed = window.confirm(
          t("confirm_language_change")
        );
        if (!confirmed) return;
        stop();
      }
      setLanguageB(code);
    },
    [recordingState, stop, setLanguageB]
  );

  const handleTranslationModeChange = useCallback(
    (mode: TranslationMode) => {
      if (recordingState === "recording") {
        const confirmed = window.confirm(
          t("confirm_mode_change")
        );
        if (!confirmed) return;
        stop();
      }
      setTranslationMode(mode);
    },
    [recordingState, stop, setTranslationMode]
  );

  // A name another speaker already has means the same person: after a
  // stop/start Soniox numbers them afresh, so this is how a name carries
  // over to the next recording (merged: one name, color and word count)
  const handleRenameSpeaker = useCallback(
    (speakerId: string, newLabel: string) => {
      const name = newLabel.trim();
      if (!name) return;
      // Also against the names as shown: an unrenamed speaker reads
      // "说话人 2" in the Chinese UI
      const same = Array.from(speakers.values()).find(
        (s) =>
          s.id !== speakerId &&
          [s.label, speakerDisplayName(s.id, s.label, t)].some(
            (n) => n.trim().toLowerCase() === name.toLowerCase()
          )
      );
      if (same) {
        mergeSpeaker(speakerId, same.id);
        removeSpeaker(speakerId);
      } else {
        renameSpeaker(speakerId, name);
      }
    },
    [speakers, mergeSpeaker, removeSpeaker, renameSpeaker]
  );

  // 会议设置 on the phone changes the same stored settings
  const meetingSetters = useMemo(
    () => ({
      setMode: handleTranslationModeChange,
      setLanguageA: handleLanguageAChange,
      setLanguageB: handleLanguageBChange,
      setTargetLangs: handleTargetLangsChange,
    }),
    [handleTranslationModeChange, handleLanguageAChange, handleLanguageBChange, handleTargetLangsChange]
  );

  const sharedProps = {
    translationMode,
    onTranslationModeChange: handleTranslationModeChange,
    languageA,
    languageB,
    onLanguageAChange: handleLanguageAChange,
    onLanguageBChange: handleLanguageBChange,
    targetLangs,
    onTargetLangsChange: handleTargetLangsChange,
    termsText,
    onTermsTextChange: setTermsText,
    selectedPresets,
    onSelectedPresetsChange: setSelectedPresets,
    customTerms,
    onCustomTermsChange: setCustomTerms,
    speakers,
    onRenameSpeaker: handleRenameSpeaker,
    recordingState,
    elapsedSeconds,
    onStart: handleStart,
    onStop: handleStop,
    ...pauseProps,
    audioAnalyser,
    entries,
    onExport: handleExport,
    onNewMeeting: handleNewMeeting,
    hasEntries: entries.length > 0,
  };

  return (
    <TooltipProvider delayDuration={300}>
    <div className="safe-top safe-x flex h-dvh overflow-hidden">
      {/* Desktop sidebar (only in sidebar layout) */}
      {desktopLayout === "sidebar" && !sidebarCollapsed && (
        <div className="hidden lg:block">
          <Sidebar {...sharedProps} onCollapse={toggleSidebar} />
        </div>
      )}

      {/* Main content */}
      <main
        className={`flex flex-1 flex-col min-w-0 ${
          desktopLayout === "floating" || (desktopLayout === "sidebar" && sidebarCollapsed && fabStyle !== "hidden")
            ? "fab-inset"
            : ""
        }`}
      >
        {/* Desktop status bar; the phone layout has its own (PhoneChrome) */}
        <div className="shrink-0 max-lg:hidden">
        <StatusBar
          recordingState={recordingState}
          elapsedSeconds={elapsedSeconds}
          paused={paused}
          error={error}
          desktopLayout={desktopLayout}
          onDesktopLayoutChange={handleDesktopLayoutChange}
          sttProvider={sttProvider}
          onSttProviderChange={handleSttProviderChange}
          r2t2Enabled={r2t2Enabled}
          audioProcessing={audioProcessing}
          onAudioProcessingChange={handleAudioProcessingChange}
          autoStop={autoStop}
          onAutoStopChange={handleAutoStopChange}
          {...(captureOptions ? { captureSource, captureOptions, onCaptureSourceChange: setCaptureSource } : {})}
          translationEngine={translationEngine}
          onTranslationEngineChange={handleTranslationEngineChange}
          t3poEnabled={t3poEnabled}
          onPresent={presentation.enter}
          {...(desktopLayout === "sidebar" && sidebarCollapsed ? { onExpandSidebar: toggleSidebar } : {})}
          meetingsLink={autosave.available}
          saveControls={
            autosave.available ? (
              <MeetingSaveControls
                status={autosave.status}
                meetingId={autosave.meetingId}
                canArchive={!!autosave.recordingsMode}
                archiveOn={archiveOn}
                onArchiveChange={setArchiveOn}
                archiving={recorder.active}
                uploading={recorder.uploading}
                uploadFailed={recorder.failed}
                unsupported={recorder.unsupported}
              />
            ) : undefined
          }
          fixButton={<TermFixButton {...termFix} />}
          captionButton={captionToggle ? <CaptionWindowButton {...captionToggle} /> : undefined}
          shareButton={
            shareable && liveShare.available ? (
              <LiveShareButton
                sharing={liveShare.sharing}
                starting={liveShare.starting}
                failing={liveShare.failing}
                viewerUrl={liveShare.viewerUrl}
                onStart={liveShare.start}
                onStop={liveShare.stop}
              />
            ) : undefined
          }
        />
        </div>

        {/* Desktop top bar (only in topbar layout) */}
        {desktopLayout === "topbar" && (
          <div className="hidden lg:block">
            <DesktopTopBar {...sharedProps} />
          </div>
        )}

        {/* Phone: top bar, one big button, bottom bar and sheets around the
            transcript; desktop: just the transcript */}
        <PhoneChrome
          termFix={termFix}
          gesturesDisabled={presentation.open}
          error={error}
          translationMode={translationMode}
          languageA={languageA}
          languageB={languageB}
          targetLangs={targetLangs}
          setters={meetingSetters}
          termsText={termsText}
          onTermsTextChange={setTermsText}
          selectedPresets={selectedPresets}
          onSelectedPresetsChange={setSelectedPresets}
          customTerms={customTerms}
          onCustomTermsChange={setCustomTerms}
          speakers={speakers}
          onRenameSpeaker={handleRenameSpeaker}
          entries={entries}
          recordingState={recordingState}
          elapsedSeconds={elapsedSeconds}
          {...pauseProps}
          onStart={handleStart}
          onStop={handleStop}
          onExport={handleExport}
          onNewMeeting={handleNewMeeting}
          onPresent={presentation.enter}
          share={
            shareable && liveShare.available
              ? {
                  sharing: liveShare.sharing,
                  starting: liveShare.starting,
                  failing: liveShare.failing,
                  viewerUrl: liveShare.viewerUrl,
                  onStart: liveShare.start,
                  onStop: liveShare.stop,
                }
              : null
          }
          save={{
            available: autosave.available,
            status: autosave.status,
            meetingId: autosave.meetingId,
            canArchive: !!autosave.recordingsMode,
            archiveOn,
            onArchiveChange: setArchiveOn,
          }}
          settings={{
            sttProvider,
            onSttProviderChange: handleSttProviderChange,
            r2t2Enabled,
            translationEngine,
            onTranslationEngineChange: handleTranslationEngineChange,
            t3poEnabled,
            audioProcessing,
            onAudioProcessingChange: handleAudioProcessingChange,
            autoStop,
            onAutoStopChange: handleAutoStopChange,
            ...(captureOptions ? { captureSource, captureOptions, onCaptureSourceChange: setCaptureSource } : {}),
          }}
        >
          {activeTopic && entries.length > 0 && (
            <p data-active-topic className="shrink-0 truncate border-b border-border px-4 py-1.5 text-xs text-gray-700" title={activeTopic}>
              <span className="font-medium text-foreground">{t("topic_used")}</span>
              <span aria-hidden> · </span>
              {activeTopic}
            </p>
          )}
          {translationMode === "presentation" ? (
            <PresentationPanel
              entries={entries}
              currentInterim={currentInterim}
              speakers={speakers}
              isRecording={recordingState === "recording"}
              isConnecting={recordingState === "connecting"}
              languageA={languageA}
              targetLangs={targetLangs}
              onStart={handleStart}
              onRenameSpeaker={handleRenameSpeaker}
              onReassignSpeaker={reassignSpeaker}
            />
          ) : (
            <TranscriptPanel
              entries={entries}
              currentInterim={currentInterim}
              speakers={speakers}
              isRecording={recordingState === "recording"}
              isConnecting={recordingState === "connecting"}
              translationMode={translationMode}
              onStart={handleStart}
              languageA={languageA}
              languageB={languageB}
              onRenameSpeaker={handleRenameSpeaker}
              // One sentence to another speaker; their other sentences stay
              onReassignSpeaker={reassignSpeaker}
            />
          )}
        </PhoneChrome>
      </main>

      {/* Desktop floating bar (only in floating layout) */}
      {/* The floating layout's toolbar; with the sidebar collapsed, a round
          button that opens into it (the open bar covered the transcript) */}
      {(desktopLayout === "floating" || (desktopLayout === "sidebar" && sidebarCollapsed)) && (
        <div className="hidden lg:block">
          <DesktopFloatingBar
            {...sharedProps}
            collapsible={desktopLayout === "sidebar"}
            captions={captionToggle}
            {...(desktopLayout === "sidebar" ? { buttonStyle: fabStyle } : {})}
          />
        </div>
      )}

      <AutoStopNotice
        state={autoStopper.state}
        listening={canPause}
        onContinue={() => {
          autoStopper.dismiss();
          handleStart();
        }}
        onDismiss={autoStopper.dismiss}
      />

      {captionWindow.win && (
        <CaptionOverlay
          win={captionWindow.win}
          entries={entries}
          speakers={speakers}
          translationMode={translationMode}
          languageA={languageA}
          languageB={languageB}
          targetLangs={targetLangs}
          recordingState={recordingState}
          paused={paused}
          onClose={captionWindow.close}
        />
      )}

      {presentation.open && (
        <PresentationMode
          entries={entries}
          speakers={speakers}
          translationMode={translationMode}
          languageA={languageA}
          languageB={languageB}
          targetLangs={targetLangs}
          recordingState={recordingState}
          elapsedSeconds={elapsedSeconds}
          {...pauseProps}
          onStart={handleStart}
          onStop={handleStop}
          onExit={presentation.exit}
        />
      )}
    </div>
    </TooltipProvider>
  );
}
