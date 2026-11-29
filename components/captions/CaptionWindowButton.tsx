"use client";

import { Captions } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useT } from "@/lib/i18n";

// 悬浮字幕: opens / closes the floating caption bar (lib/captionWindow.ts).
// Only rendered where that window can be opened (Chrome / Edge, Electron).
export default function CaptionWindowButton({
  open,
  onToggle,
  iconOnly = false,
}: {
  open: boolean;
  onToggle: () => void;
  // The floating toolbar: a round icon button like its neighbours
  iconOnly?: boolean;
}) {
  const t = useT();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onToggle}
          aria-pressed={open}
          aria-label={iconOnly ? t("caption_window") : undefined}
          data-caption-button
          className={
            iconOnly
              ? "inline-flex size-10 items-center justify-center rounded-md text-foreground transition-colors hover:bg-muted aria-pressed:bg-muted"
              : "inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-2 text-sm text-foreground transition-colors hover:bg-muted aria-pressed:border-foreground aria-pressed:bg-muted"
          }
        >
          <Captions className={iconOnly ? "size-5" : "size-4 shrink-0"} />
          {!iconOnly && <span>{t("caption_window")}</span>}
        </button>
      </TooltipTrigger>
      <TooltipContent side={iconOnly ? "top" : "bottom"}>{t(open ? "caption_window_close" : "caption_window_title")}</TooltipContent>
    </Tooltip>
  );
}
