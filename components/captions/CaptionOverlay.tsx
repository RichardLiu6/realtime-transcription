"use client";

import { useEffect, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Minus, Plus, X } from "lucide-react";
import type { BilingualEntry, SpeakerInfo, TranslationMode } from "@/types/bilingual";
import { useLanguageName, useLocale, useT, type Locale } from "@/lib/i18n";
import { useStoredState } from "@/lib/useStoredState";
import { meetingLanguages, sameText, sentenceIn, type SentenceText } from "@/lib/meetingLanguages";
import { Caption, LIGHT_SPEAKER_COLORS, THEMES } from "@/components/PresentationMode";
import { FALLBACK_SPEAKER_COLOR, speakerDisplayName } from "@/hooks/useSpeakerManager";

// Floating caption bar (like Zoom's translated captions): the latest one to
// three sentences in the viewer's language, large, with the original small
// above it, over every other app. Rendered with a portal into the window
// from lib/captionWindow.ts (Document PiP, or the Electron overlay); it only
// displays the page's state, so recording carries on.

const FONT_SIZES = [14, 16, 18, 20, 22, 24, 28, 32, 40];
const DEFAULT_FONT_SIZE = 22;
const LINE_CHOICES = [1, 2, 3] as const;
type Lines = (typeof LINE_CHOICES)[number];
// The toolbar shows on hover; at first for a few seconds so it is found
const INTRO_MS = 4000;

const COLORS = THEMES.dark;
const BAR_BG = "rgba(10, 10, 10, 0.82)";

const isFontSize = (v: unknown): v is number => typeof v === "number" && FONT_SIZES.includes(v);
const isLines = (v: unknown): v is Lines => v === 1 || v === 2 || v === 3;
const isString = (v: unknown): v is string => typeof v === "string";
const isBoolean = (v: unknown): v is boolean => typeof v === "boolean";

// The language captions are shown in: the stored choice, else the
// interface language when the meeting has it (two-way, multilingual) or the
// target language (one-way: the point of it), else the second language
export function captionLanguage(
  langs: string[],
  stored: string,
  locale: Locale,
  mode: TranslationMode,
  languageB: string
): string {
  if (langs.includes(stored)) return stored;
  if (mode === "one_way" && langs.includes(languageB)) return languageB;
  if (langs.includes(locale)) return locale;
  return langs[1] ?? langs[0] ?? "en";
}

// Electron's frameless window is dragged by its background
const drag = { WebkitAppRegion: "drag" } as CSSProperties;
const noDrag = { WebkitAppRegion: "no-drag" } as CSSProperties;

interface CaptionOverlayProps {
  win: Window;
  entries: BilingualEntry[];
  speakers: Map<string, SpeakerInfo>;
  translationMode: TranslationMode;
  languageA: string[];
  languageB: string;
  targetLangs: string[];
  recordingState: "idle" | "connecting" | "recording";
  paused?: boolean;
  onClose: () => void;
}

export default function CaptionOverlay({ win, ...props }: CaptionOverlayProps) {
  return createPortal(<CaptionBar {...props} />, win.document.body);
}

function CaptionBar({
  entries,
  speakers,
  translationMode,
  languageA,
  languageB,
  targetLangs,
  recordingState,
  paused = false,
  onClose,
}: Omit<CaptionOverlayProps, "win">) {
  const t = useT();
  const locale = useLocale();
  const langName = useLanguageName();
  const [fontSize, setFontSize] = useStoredState("captionFontSize", DEFAULT_FONT_SIZE, isFontSize);
  const [lines, setLines] = useStoredState<Lines>("captionLines", 2, isLines);
  const [storedLang, setLang] = useStoredState("captionLanguage", "", isString);
  const [showOriginal, setShowOriginal] = useStoredState("captionShowOriginal", true, isBoolean);

  const [intro, setIntro] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setIntro(false), INTRO_MS);
    return () => clearTimeout(timer);
  }, []);

  const transcribeOnly = translationMode === "transcribe";
  const langs = meetingLanguages(translationMode, languageA, languageB, targetLangs, entries);
  const lang = captionLanguage(langs, storedLang, locale, translationMode, languageB);

  const speakerColor = (id: string) => {
    const base = speakers.get(id)?.color ?? FALLBACK_SPEAKER_COLOR;
    return LIGHT_SPEAKER_COLORS[base] ?? "#d4d4d8";
  };

  // The latest sentences, the one being spoken included
  const recent = entries.filter((e) => e.isFinal || e.originalText || e.interimOriginal).slice(-lines);
  const sizeIndex = FONT_SIZES.indexOf(fontSize);

  const blocks = recent.map((e, i) => {
    const original: SentenceText | null =
      e.originalText || e.interimOriginal
        ? { text: e.originalText, interim: e.isFinal ? "" : (e.interimOriginal ?? ""), provisional: false, isOriginal: true }
        : null;
    // The sentence in the chosen language: the original when spoken in it,
    // else its translation (null while the translation is on its way)
    const main = transcribeOnly ? original : sentenceIn(e, lang, translationMode, languageA, languageB);
    const translated = !!main && !main.isOriginal && !(e.isFinal && sameText(main.text, e.originalText));
    // Original small above the translation; without a translation yet, the
    // original is all there is
    const small = original && translated && showOriginal ? original : null;
    const big = main && (main.isOriginal || translated) ? main : original;
    const bigIsTranslation = !!big && !big.isOriginal;
    // The name once per turn (a small window has no room to repeat it),
    // unless the line carries the original anyway
    const sameSpeaker = i > 0 && recent[i - 1].speaker === e.speaker;
    const showSpeaker = !sameSpeaker || !!small;
    return (
      <div key={e.id} data-caption-item className="shrink-0" style={{ marginTop: "0.3em" }}>
        {showSpeaker && (
          <p
            data-caption-original={small ? "" : undefined}
            style={{ fontSize: "0.62em", lineHeight: 1.35, color: "#d4d4d4" }}
          >
            {!sameSpeaker && (
              <span data-caption-speaker className="font-semibold" style={{ color: speakerColor(e.speaker) }}>
                {speakerDisplayName(e.speaker, speakers.get(e.speaker)?.label, t)}
              </span>
            )}
            {small && (
              <>
                {!sameSpeaker && <span aria-hidden> · </span>}
                <Caption s={small} colors={COLORS} />
              </>
            )}
          </p>
        )}
        {big && (
          <p
            data-caption-main
            data-translation={bigIsTranslation || undefined}
            style={{ color: COLORS.text, lineHeight: 1.3 }}
          >
            <Caption s={big} colors={COLORS} />
          </p>
        )}
      </div>
    );
  });

  const showLanguage = !transcribeOnly && langs.length > 1;
  const button =
    "inline-flex h-6 items-center gap-0.5 rounded border border-white/25 px-1.5 text-xs hover:border-white/70 disabled:opacity-40";

  return (
    <div
      data-caption-overlay
      className="group relative flex h-screen w-screen flex-col overflow-hidden rounded-lg"
      style={{ backgroundColor: BAR_BG, color: COLORS.text, colorScheme: "dark", ...drag }}
    >
      {/* Settings: over the captions on hover, so the text never moves */}
      <div
        role="toolbar"
        aria-label={t("caption_window")}
        data-caption-controls
        data-visible={intro || undefined}
        className={`absolute top-0 right-0 left-0 z-10 flex flex-wrap items-center gap-1.5 px-2 py-1 text-xs transition-opacity duration-200 group-hover:opacity-100 focus-within:opacity-100 ${
          intro ? "opacity-100" : "opacity-0"
        }`}
        style={{ backgroundColor: "rgba(23, 23, 23, 0.96)", borderBottom: "1px solid #404040" }}
      >
        {showLanguage && (
          <select
            aria-label={t("present_language")}
            title={t("present_language")}
            value={lang}
            onChange={(e) => setLang(e.target.value)}
            data-caption-language
            className="h-6 rounded border border-white/25 bg-neutral-900 px-1 text-xs text-neutral-100"
            style={noDrag}
          >
            {langs.map((l) => (
              <option key={l} value={l}>
                {langName(l)}
              </option>
            ))}
          </select>
        )}
        {!transcribeOnly && (
          <label className="inline-flex items-center gap-1" style={noDrag}>
            <input
              type="checkbox"
              checked={showOriginal}
              onChange={(e) => setShowOriginal(e.target.checked)}
              data-caption-show-original
              className="size-3"
              style={{ accentColor: "#f5f5f5" }}
            />
            {t("original_text")}
          </label>
        )}
        <div role="radiogroup" aria-label={t("caption_lines")} className="inline-flex items-center gap-0.5" style={noDrag}>
          <span className="mr-0.5 opacity-80">{t("caption_lines")}</span>
          {LINE_CHOICES.map((n) => (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={lines === n}
              onClick={() => setLines(n)}
              className="h-6 min-w-6 rounded border border-white/25 px-1 hover:border-white/70 aria-checked:border-white aria-checked:bg-white aria-checked:text-neutral-900"
            >
              {n}
            </button>
          ))}
        </div>
        <div className="inline-flex items-center gap-0.5" style={noDrag}>
          <button
            type="button"
            aria-label={t("present_smaller")}
            title={t("present_smaller")}
            disabled={sizeIndex <= 0}
            onClick={() => setFontSize(FONT_SIZES[Math.max(0, sizeIndex - 1)])}
            className={button}
          >
            A<Minus className="size-3" />
          </button>
          <button
            type="button"
            aria-label={t("present_larger")}
            title={t("present_larger")}
            disabled={sizeIndex >= FONT_SIZES.length - 1}
            onClick={() => setFontSize(FONT_SIZES[Math.min(FONT_SIZES.length - 1, sizeIndex + 1)])}
            className={`${button} font-semibold`}
          >
            A<Plus className="size-3" />
          </button>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={t("caption_window_close")}
          title={t("caption_window_close")}
          data-caption-close
          className={`${button} ml-auto`}
          style={noDrag}
        >
          <X className="size-3.5" />
        </button>
      </div>

      {/* Captions: bottom-anchored, older lines leave at the top */}
      <div
        role="log"
        aria-live="polite"
        data-caption-log
        className="flex min-h-0 flex-1 flex-col justify-end overflow-hidden px-3 pb-2"
        style={{
          fontSize: `${fontSize}px`,
          maskImage: "linear-gradient(to bottom, transparent 0, #000 22%)",
          WebkitMaskImage: "linear-gradient(to bottom, transparent 0, #000 22%)",
        }}
      >
        {blocks.length > 0 ? (
          blocks
        ) : (
          <p className="shrink-0 text-center" style={{ color: COLORS.muted, fontSize: "max(14px, 0.7em)" }}>
            {recordingState === "recording" ? (paused ? t("paused") : t("listening")) : t("present_empty")}
          </p>
        )}
      </div>
    </div>
  );
}
