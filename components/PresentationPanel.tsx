"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import ReadyCard from "@/components/ReadyCard";
import { SONIOX_LANGUAGES, type BilingualEntry, type SpeakerInfo } from "@/types/bilingual";
import { useLanguageName, useT } from "@/lib/i18n";
import { useStoredState } from "@/lib/useStoredState";
import { sameText, sentenceIn } from "@/lib/meetingLanguages";
import { FALLBACK_SPEAKER_COLOR, speakerDisplayName } from "@/hooks/useSpeakerManager";
import SpeakerName from "@/components/SpeakerName";
import ReassignSentence, { type SpeakerOption } from "@/components/ReassignSentence";

interface PresentationPanelProps {
  entries: BilingualEntry[];
  currentInterim: string;
  speakers: Map<string, SpeakerInfo>;
  isRecording: boolean;
  isConnecting: boolean;
  languageA: string[];
  targetLangs: string[];
  onStart: () => void;
  // Shared-captions viewer (/live): the columns it picked, whether the
  // original is one of them, and no recording controls or card filter
  showOriginal?: boolean;
  viewer?: boolean;
  // One sentence to another (or a new) speaker; not for viewers
  onReassignSpeaker?: (entryId: string, speakerId: string) => void;
  // Click a name to rename the speaker everywhere; not for viewers
  onRenameSpeaker?: (speakerId: string, newLabel: string) => void;
}

// Below this width per column (原文 + one per language, plus the # column)
// the table is unreadable — the audit found the third language cut off at
// 1024px and 1.5 columns on a phone — so it becomes one card per sentence
const MIN_COLUMN_WIDTH = 250;
const INDEX_COLUMN_WIDTH = 72;

// Card view filter: every language, the original only, or one language
const FILTER_ALL = "all";
const FILTER_ORIGINAL = "original";
const isString = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const isBoolean = (v: unknown): v is boolean => typeof v === "boolean";
type Layout = "auto" | "table" | "cards";
const LAYOUTS: Layout[] = ["auto", "table", "cards"];
const isLayout = (v: unknown): v is Layout => v === "auto" || v === "table" || v === "cards";
const LAYOUT_LABEL = { auto: "multi_layout_auto", table: "multi_layout_table", cards: "multi_layout_cards" } as const;

const Cursor = () => (
  <span className="blink-cursor ml-0.5 inline-block h-4 w-0.5 bg-gray-400 align-text-bottom" />
);

// The spoken text in the 原文 column (with the live, unconfirmed tail)
function OriginalText({ entry }: { entry: BilingualEntry }) {
  if (entry.isFinal) return <span>{entry.originalText}</span>;
  return (
    <>
      {entry.originalText && <span className="text-foreground/80">{entry.originalText}</span>}
      {/* Not yet confirmed by the engine: lighter, still readable */}
      {entry.interimOriginal && <span className="text-gray-500">{entry.interimOriginal}</span>}
      <Cursor />
    </>
  );
}

// One language's text of a sentence. A same-language column that only
// repeats the original is muted and marked "= 原文" rather than shown at
// full weight a second time (still there to read or copy).
function TargetText({
  entry,
  lang,
  markSame,
  finalOnly,
}: {
  entry: BilingualEntry;
  lang: string;
  markSame: boolean;
  finalOnly: boolean;
}) {
  const t = useT();
  // Complete sentences only: a provisional translation (rewritten every
  // second while it is being revised) waits for the final one
  const text = finalOnly && entry.translationProvisional ? undefined : entry.translations?.[lang];
  if (!text) {
    return entry.isFinal ? (
      <span className="text-muted-foreground animate-pulse">{t("translating")}</span>
    ) : null;
  }
  if (markSame && entry.isFinal && sameText(text, entry.originalText)) {
    return (
      <span data-translation data-same-as-original className="text-muted-foreground">
        <span
          title={t("same_as_original_title")}
          className="mr-1.5 inline-block rounded-full border border-gray-300 px-1.5 text-[11px] font-medium leading-4 text-gray-600"
        >
          {t("same_as_original")}
        </span>
        {text}
      </span>
    );
  }
  // Provisional (still being revised): dotted underline, not a paler color
  // or italics — it must stay readable
  return (
    <span
      data-translation
      title={entry.translationProvisional ? t("translation_provisional") : undefined}
      className={
        entry.translationProvisional
          ? "text-gray-700 underline decoration-dotted decoration-gray-400 underline-offset-4"
          : undefined
      }
    >
      {text}
    </span>
  );
}

function LanguageChip({ code }: { code?: string }) {
  return (
    <span className="inline-block rounded-full bg-gray-100 px-1.5 py-0.5 text-[10px] text-gray-600">
      {code?.toUpperCase() || "?"}
    </span>
  );
}

interface RowProps {
  entry: BilingualEntry;
  index: number;
  targetLangs: string[];
  showOriginal: boolean;
  speakerName: string;
  speakerColor: string;
  // The previous row is someone else: name the speaker. Further sentences
  // of the same speaker stay short (one line instead of three in the #
  // column), so a busy meeting moves less
  speakerChange: boolean;
  finalOnly: boolean;
  speakerOptions?: SpeakerOption[];
  onReassign?: (entryId: string, speakerId: string) => void;
  onRename?: (speakerId: string, newLabel: string) => void;
}

// The per-sentence speaker fix, for a finished sentence on the host's page
function Reassign({ entry, speakerOptions, onReassign }: Pick<RowProps, "entry" | "speakerOptions" | "onReassign">) {
  if (!entry.isFinal || !onReassign || !speakerOptions) return null;
  return <ReassignSentence entryId={entry.id} speaker={entry.speaker} speakerOptions={speakerOptions} onReassign={onReassign} />;
}

// The speaker's name; on the host's page a click renames them
function Name({
  entry,
  speakerName,
  speakerColor,
  speakerOptions,
  onRename,
}: Pick<RowProps, "entry" | "speakerName" | "speakerColor" | "speakerOptions" | "onRename">) {
  if (!onRename) return speakerName;
  return (
    <SpeakerName
      speakerId={entry.speaker}
      name={speakerName}
      color={speakerColor}
      speakerOptions={speakerOptions ?? []}
      onRename={onRename}
    />
  );
}

// Memoized: while someone is speaking only the live row re-renders
const Row = memo(function Row({
  entry,
  index,
  targetLangs,
  showOriginal,
  speakerName,
  speakerColor,
  speakerChange,
  finalOnly,
  speakerOptions,
  onReassign,
  onRename,
}: RowProps) {
  return (
    <tr
      className={`group align-top ${speakerChange ? "border-t border-border" : ""}`}
      data-speaker-change={speakerChange || undefined}
    >
      <td className="px-3 py-2 text-muted-foreground">
        {/* Who said it, in their color (same source as the speaker panel) */}
        {speakerChange && (
          <div data-speaker className="mb-0.5 break-words text-xs font-medium" style={{ color: speakerColor }}>
            <Name
              entry={entry}
              speakerName={speakerName}
              speakerColor={speakerColor}
              speakerOptions={speakerOptions}
              onRename={onRename}
            />
          </div>
        )}
        <div className="flex items-center gap-1.5 text-xs tabular-nums">
          {index + 1}
          <LanguageChip code={entry.language} />
          <Reassign entry={entry} speakerOptions={speakerOptions} onReassign={onReassign} />
        </div>
      </td>
      {/* The transcript is always shown once, whatever the columns (a
          viewer may leave it out) */}
      {showOriginal && (
        <td className="px-3 py-2 bg-blue-50/40">
          <OriginalText entry={entry} />
        </td>
      )}
      {/* Every column is a translation — including the spoken language's,
          which gets a clean version fully in that language */}
      {targetLangs.map((lang) => (
        <td key={lang} className="px-3 py-2">
          <TargetText entry={entry} lang={lang} markSame finalOnly={finalOnly} />
        </td>
      ))}
    </tr>
  );
});

interface CardProps extends RowProps {
  filter: string;
}

// Narrow screens: one card per sentence — speaker and original on top, then
// each language with its name. A filter shows just one language.
const Card = memo(function Card({
  entry,
  index,
  targetLangs,
  showOriginal,
  speakerName,
  speakerColor,
  speakerChange,
  finalOnly,
  filter,
  speakerOptions,
  onReassign,
  onRename,
}: CardProps) {
  const t = useT();
  const langName = useLanguageName();
  const single = filter !== FILTER_ALL && filter !== FILTER_ORIGINAL ? filter : null;
  const raw = single ? sentenceIn(entry, single, "presentation", [], "") : null;
  const text = raw && finalOnly ? (raw.provisional ? null : { ...raw, interim: "" }) : raw;
  return (
    <article
      data-card
      data-speaker-change={speakerChange || undefined}
      className={`group px-4 ${speakerChange ? "border-t border-border pt-3 pb-1.5" : "pt-1.5 pb-1.5"}`}
    >
      {/* The speaker once per turn; their next sentences follow under it */}
      {speakerChange && (
        <div className="mb-1 flex items-center gap-2 text-xs">
          <span data-speaker className="font-semibold" style={{ color: speakerColor }}>
            <Name
              entry={entry}
              speakerName={speakerName}
              speakerColor={speakerColor}
              speakerOptions={speakerOptions}
              onRename={onRename}
            />
          </span>
          <span className="tabular-nums text-muted-foreground">#{index + 1}</span>
          <LanguageChip code={entry.language} />
        </div>
      )}
      {single ? (
        // Just the chosen language: its translation, or the original while
        // a sentence spoken in it is still being translated
        <p className="leading-relaxed">
          {text ? (
            <>
              <span
                data-translation={text.isOriginal ? undefined : ""}
                className={
                  text.provisional ? "underline decoration-dotted decoration-gray-400 underline-offset-4" : undefined
                }
              >
                {text.text}
              </span>
              {text.interim && <span className="text-gray-500">{text.interim}</span>}
            </>
          ) : entry.isFinal ? (
            <span className="text-muted-foreground animate-pulse">{t("translating")}</span>
          ) : null}
          <Reassign entry={entry} speakerOptions={speakerOptions} onReassign={onReassign} />
        </p>
      ) : (
        <>
          {showOriginal && (
            <p className="rounded bg-blue-50/60 px-2 py-1 leading-relaxed">
              <OriginalText entry={entry} />
              <Reassign entry={entry} speakerOptions={speakerOptions} onReassign={onReassign} />
            </p>
          )}
          {filter === FILTER_ALL &&
            targetLangs.map((lang) => (
              <div key={lang} className="mt-2 border-l-2 border-gray-200 pl-2.5 leading-relaxed">
                <div className="text-xs font-medium text-gray-600">{langName(lang)}</div>
                <TargetText entry={entry} lang={lang} markSame finalOnly={finalOnly} />
              </div>
            ))}
        </>
      )}
    </article>
  );
});

// Short, native language names for the filter buttons ("中文", "English")
function nativeName(code: string): string {
  return SONIOX_LANGUAGES.find((l) => l.code === code)?.name ?? code.toUpperCase();
}

function PresentationPanel({
  entries,
  speakers,
  isRecording,
  isConnecting,
  languageA,
  targetLangs,
  onStart,
  showOriginal = true,
  viewer = false,
  onReassignSpeaker,
  onRenameSpeaker,
}: PresentationPanelProps) {
  const t = useT();
  const langName = useLanguageName();
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [isAtBottom, setIsAtBottom] = useState(true);
  const [width, setWidth] = useState(0);
  const [storedFilter, setFilter] = useStoredState("multiFilter", FILTER_ALL, isString);
  // A language that is no longer a column falls back to everything; a
  // viewer has already picked its columns
  const filter =
    !viewer && (storedFilter === FILTER_ORIGINAL || targetLangs.includes(storedFilter)) ? storedFilter : FILTER_ALL;
  // Complete sentences only: no live row, no provisional translations —
  // calmer when many people talk (a viewer chooses for themselves)
  const [finalOnly, setFinalOnly] = useStoredState("multiFinalOnly", false, isBoolean);
  // 排列: columns side by side (并列) or one card per sentence with the
  // languages under each other (上下); 自动 picks by the panel's width
  const [layout, setLayout] = useStoredState<Layout>("multiLayout", "auto", isLayout);

  // The panel's own width (the sidebar takes part of the window)
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const columns = targetLangs.length + (showOriginal ? 1 : 0);
  // One language (or the original) is a single column: a list reads better
  const narrow = width > 0 && width < columns * MIN_COLUMN_WIDTH + INDEX_COLUMN_WIDTH;
  const cards = filter !== FILTER_ALL || layout === "cards" || (layout === "auto" && narrow);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const handleScroll = () => {
      setIsAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 60);
    };
    el.addEventListener("scroll", handleScroll, { passive: true });
    return () => el.removeEventListener("scroll", handleScroll);
  }, []);

  // Follow new text (instant, once per frame — a smooth scroll restarted on
  // every update stutters). Not while text in the panel is selected: someone
  // is reading or copying it
  useEffect(() => {
    if (!isAtBottom) return;
    const el = scrollRef.current;
    if (!el) return;
    const frame = requestAnimationFrame(() => {
      const selection = document.getSelection();
      if (selection && !selection.isCollapsed && el.contains(selection.anchorNode)) return;
      el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(frame);
  }, [entries, isAtBottom, cards, filter, finalOnly]);

  const scrollToBottom = useCallback(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, []);

  // Rows with visible content (live rows appear once text arrives; none
  // with complete sentences only)
  const rows = entries.filter((e) => e.isFinal || (!finalOnly && (e.originalText || e.interimOriginal)));
  // Scrolled up to read: how many sentences arrived since (the page holds
  // still meanwhile; the button says there is more)
  const [rowsWhenLeft, setRowsWhenLeft] = useState<number | null>(null);
  if (!isAtBottom && rowsWhenLeft === null) setRowsWhenLeft(rows.length);
  if (isAtBottom && rowsWhenLeft !== null) setRowsWhenLeft(null);
  const newRows = rowsWhenLeft === null ? 0 : Math.max(0, rows.length - rowsWhenLeft);
  // Everyone the sentence fix can move a sentence to (stable for the memoized rows)
  const speakerOptions = useMemo<SpeakerOption[] | undefined>(
    () =>
      onReassignSpeaker
        ? Array.from(speakers.values(), (s) => ({ id: s.id, name: speakerDisplayName(s.id, s.label, t), color: s.color }))
        : undefined,
    [speakers, onReassignSpeaker, t]
  );
  const speakerOf = (e: BilingualEntry) => {
    const info = speakers.get(e.speaker);
    return {
      speakerName: speakerDisplayName(e.speaker, info?.label, t),
      speakerColor: info?.color ?? FALLBACK_SPEAKER_COLOR,
    };
  };

  const filterOptions = [
    { value: FILTER_ALL, label: t("filter_all") },
    { value: FILTER_ORIGINAL, label: t("original_text") },
    ...targetLangs.map((lang) => ({ value: lang, label: nativeName(lang) })),
  ];

  return (
    <div ref={rootRef} className="relative flex flex-1 flex-col overflow-hidden">
      {entries.length > 0 && (
        <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-border px-4 py-2">
          {!viewer && (
            <div
              role="radiogroup"
              aria-label={t("multi_filter")}
              data-multi-filter
              className="flex shrink-0 items-center gap-1.5"
            >
              <span className="mr-1 shrink-0 text-xs text-gray-600">{t("multi_filter")}</span>
              {filterOptions.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  role="radio"
                  aria-checked={filter === o.value}
                  onClick={() => setFilter(o.value)}
                  className="shrink-0 rounded-full border border-border px-2.5 py-1 text-xs text-gray-700 transition-colors hover:bg-muted aria-checked:border-foreground aria-checked:bg-foreground aria-checked:text-background"
                >
                  {o.label}
                </button>
              ))}
            </div>
          )}
          {/* Side by side or stacked (every language shown, so not with a filter) */}
          {filter === FILTER_ALL && (
            <div
              role="radiogroup"
              aria-label={t("multi_layout")}
              data-multi-layout
              className="ml-2 flex shrink-0 items-center gap-1.5 border-l border-border pl-3"
            >
              <span className="mr-1 shrink-0 text-xs text-gray-600">{t("multi_layout")}</span>
              {LAYOUTS.map((l) => (
                <button
                  key={l}
                  type="button"
                  role="radio"
                  aria-checked={layout === l}
                  data-layout={l}
                  onClick={() => setLayout(l)}
                  title={l === "auto" ? t("multi_layout_auto_hint") : undefined}
                  className="shrink-0 rounded-full border border-border px-2.5 py-1 text-xs text-gray-700 transition-colors hover:bg-muted aria-checked:border-foreground aria-checked:bg-foreground aria-checked:text-background"
                >
                  {t(LAYOUT_LABEL[l])}
                </button>
              ))}
            </div>
          )}
          <label className="ml-auto flex shrink-0 cursor-pointer items-center gap-1.5 pl-2 text-xs text-gray-700">
            <input
              type="checkbox"
              data-final-only
              checked={finalOnly}
              onChange={(e) => setFinalOnly(e.target.checked)}
              className="size-3.5 accent-foreground"
            />
            {t("present_final_only")}
          </label>
        </div>
      )}

      <div ref={scrollRef} role="log" aria-live="polite" className="flex-1 overflow-auto">
        {rows.length === 0 ? (
          <div className="flex min-h-full items-center justify-center px-4 py-6">
            {viewer ? (
              <p className="text-sm text-gray-600">{t("live_waiting")}</p>
            ) : isRecording ? (
              <p className="text-sm text-muted-foreground">{t("listening")}</p>
            ) : (
              <ReadyCard
                translationMode="presentation"
                languageA={languageA}
                languageB=""
                targetLangs={targetLangs}
                connecting={isConnecting}
                onStart={onStart}
              />
            )}
          </div>
        ) : cards ? (
          <div className="text-sm">
            {rows.map((entry, idx) => (
              <Card
                speakerChange={idx === 0 || rows[idx - 1].speaker !== entry.speaker}
                finalOnly={finalOnly}
                key={entry.id}
                entry={entry}
                index={idx}
                targetLangs={targetLangs}
                showOriginal={showOriginal}
                filter={filter}
                speakerOptions={speakerOptions}
                onReassign={onReassignSpeaker}
                onRename={onRenameSpeaker}
                {...speakerOf(entry)}
              />
            ))}
          </div>
        ) : (
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-background border-b border-border z-10">
              <tr>
                <th scope="col" className="text-left px-3 py-2 font-medium text-muted-foreground w-24">#</th>
                {showOriginal && (
                  <th scope="col" className="text-left px-3 py-2 font-medium text-muted-foreground min-w-[200px]">
                    {t("original_text")}
                  </th>
                )}
                {targetLangs.map((lang) => (
                  <th
                    key={lang}
                    scope="col"
                    className="text-left px-3 py-2 font-medium text-muted-foreground min-w-[200px]"
                  >
                    {langName(lang)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((entry, idx) => (
                <Row
                  speakerChange={idx === 0 || rows[idx - 1].speaker !== entry.speaker}
                  finalOnly={finalOnly}
                  key={entry.id}
                  entry={entry}
                  index={idx}
                  targetLangs={targetLangs}
                  showOriginal={showOriginal}
                  speakerOptions={speakerOptions}
                  onReassign={onReassignSpeaker}
                  onRename={onRenameSpeaker}
                  {...speakerOf(entry)}
                />
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Scrolled up to read: a way back to the live sentence, with how
          much was said meanwhile */}
      {!isAtBottom &&
        rows.length > 0 &&
        (newRows > 0 ? (
          <button
            type="button"
            onClick={scrollToBottom}
            data-new-rows={newRows}
            aria-label={`${t("scroll_to_latest")} (${t("new_items", { count: newRows })})`}
            className="absolute bottom-4 left-1/2 z-20 -translate-x-1/2 rounded-full bg-foreground px-3 py-1.5 text-xs font-medium text-background shadow-lg hover:bg-foreground/90"
          >
            {t("new_items", { count: newRows })}
          </button>
        ) : (
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={scrollToBottom}
            aria-label={t("scroll_to_latest")}
            data-scroll-latest
            className="absolute bottom-4 right-4 z-20 rounded-full bg-zinc-500/30 text-white shadow-lg backdrop-blur-sm hover:bg-zinc-600/80 hover:text-white"
          >
            <ChevronDown className="size-4" />
          </Button>
        ))}
    </div>
  );
}

// Memoized so the once-per-second recording timer doesn't re-render the table
export default memo(PresentationPanel);
