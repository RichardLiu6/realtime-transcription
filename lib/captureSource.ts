// Labels for the audio sources (收音来源): the mic; the iOS app's phone audio
// + mic; a desktop browser's meeting tab (or computer sound) + mic; in the
// desktop app (Electron) that same "tab" source is the system sound + mic.
// Read at render time; the source row only appears after hydration (its
// options come from the client), so no mismatch.
import type { TranslationKey } from "@/lib/i18n";
import { isDesktopApp } from "@/lib/tabAudio";
import type { CaptureSource } from "@/types/bilingual";

export const CAPTURE_LABEL: Record<CaptureSource, TranslationKey> = {
  mic: "capture_mic",
  system: "capture_system",
  get tab(): TranslationKey {
    return isDesktopApp() ? "capture_desktop" : "capture_tab";
  },
};

export const CAPTURE_DESC: Record<CaptureSource, TranslationKey> = {
  mic: "capture_mic_desc",
  system: "capture_system_desc",
  get tab(): TranslationKey {
    return isDesktopApp() ? "capture_desktop_desc" : "capture_tab_desc";
  },
};

export const tabHintKey = (): TranslationKey => (isDesktopApp() ? "ready_capture_desktop_hint" : "ready_capture_tab_hint");
