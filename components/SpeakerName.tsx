"use client";

import { useEffect, useRef, useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { SpeakerOption } from "@/components/ReassignSentence";
import { useT } from "@/lib/i18n";

interface SpeakerNameEditorProps {
  speakerId: string;
  name: string;
  color: string;
  otherSpeakers: SpeakerOption[];
  onRename: (speakerId: string, newLabel: string) => void;
  onClose: () => void;
}

// Inline rename. Picking (or typing) a name another speaker already has
// marks them as the same person — how a name survives stop/start.
export function SpeakerNameEditor({
  speakerId,
  name,
  color,
  otherSpeakers,
  onRename,
  onClose,
}: SpeakerNameEditorProps) {
  const t = useT();
  const [value, setValue] = useState(name);
  const inputRef = useRef<HTMLInputElement>(null);
  // Enter / Esc unmount the input, which can still fire a blur
  const doneRef = useRef(false);

  useEffect(() => {
    inputRef.current?.select();
  }, []);

  const finish = (label: string | null) => {
    if (doneRef.current) return;
    doneRef.current = true;
    if (label && label.trim() && label.trim() !== name) onRename(speakerId, label.trim());
    onClose();
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <input
        ref={inputRef}
        autoFocus
        value={value}
        placeholder={t("speaker_name_placeholder")}
        aria-label={t("rename_speaker")}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => finish(value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") finish(value);
          if (e.key === "Escape") finish(null);
        }}
        className="w-40 rounded border border-blue-300 bg-white px-2 py-0.5 text-sm font-semibold focus:outline-none"
        style={{ color }}
      />
      {otherSpeakers.length > 0 && (
        <>
          <span className="text-xs text-muted-foreground">{t("same_person_as")}</span>
          {otherSpeakers.map((s) => (
            <button
              key={s.id}
              type="button"
              // Keep the input focused, so its blur doesn't save first
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => finish(s.name)}
              className="rounded-full border border-gray-200 px-2 py-0.5 text-xs text-gray-700 hover:bg-gray-100"
            >
              {s.name}
            </button>
          ))}
        </>
      )}
    </div>
  );
}

// A speaker's name that opens the rename editor when clicked. In a popover,
// not inline: the multilingual table's # column is too narrow for the input
// and would push the other columns aside.
export default function SpeakerName({
  speakerId,
  name,
  color,
  speakerOptions,
  onRename,
}: {
  speakerId: string;
  name: string;
  color: string;
  speakerOptions: SpeakerOption[];
  onRename: (speakerId: string, newLabel: string) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={t("rename_speaker")}
          data-rename-speaker={speakerId}
          className="break-words text-left transition hover:opacity-70"
          style={{ color }}
        >
          {name}
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="start"
        className="w-auto max-w-72 p-2"
        // Tapping elsewhere saves, like leaving the inline input: touch
        // browsers don't always blur it before the popover closes
        onInteractOutside={() => {
          if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
        }}
      >
        <SpeakerNameEditor
          speakerId={speakerId}
          name={name}
          color={color}
          otherSpeakers={speakerOptions.filter((s) => s.id !== speakerId)}
          onRename={onRename}
          onClose={() => setOpen(false)}
        />
      </PopoverContent>
    </Popover>
  );
}
