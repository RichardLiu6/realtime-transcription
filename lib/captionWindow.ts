"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { nativeStt } from "@/lib/native/stt";

// An external window for the floating caption bar (components/captions/
// CaptionOverlay.tsx), so the captions stay over Zoom / Lark / Meet.
//
// - Chrome / Edge: Document Picture-in-Picture (always on top of every app,
//   opened from a click). The pattern is Chrome's own (Spotify miniplayer):
//   requestWindow → copy the page's stylesheets → React portal into its body.
// - The Electron desktop app (desktop/, window.ablDesktop.isElectron): a
//   plain popup named "abl-captions" — the shell turns that one window into a
//   frameless, transparent, always-on-top overlay. Keep the name and features.
// - Anything else (Safari, Firefox, phones, the mobile app): unsupported, no
//   button. A normal browser popup would fall behind the meeting app.
//
// The window lives in the same JS context, so the overlay follows the page's
// live state and recording is untouched by opening or closing it.

export type CaptionWindowKind = "pip" | "electron";

export const ELECTRON_CAPTION_WINDOW_NAME = "abl-captions";
const ELECTRON_FEATURES = "popup,width=900,height=180";
const PIP_SIZE = { width: 760, height: 200 };

interface DocumentPictureInPicture {
  requestWindow(options?: { width?: number; height?: number; disallowReturnToOpener?: boolean }): Promise<Window>;
  window: Window | null;
}

function pipApi(): DocumentPictureInPicture | null {
  const api = (window as unknown as { documentPictureInPicture?: DocumentPictureInPicture }).documentPictureInPicture;
  return api && typeof api.requestWindow === "function" ? api : null;
}

function isElectron(): boolean {
  return !!(window as unknown as { ablDesktop?: { isElectron?: boolean } }).ablDesktop?.isElectron;
}

export function captionWindowKind(): CaptionWindowKind | null {
  if (typeof window === "undefined") return null;
  if (isElectron()) return "electron";
  // The mobile app's web view has no PiP API anyway; touch-first devices
  // have no meeting app to float over
  if (nativeStt() || window.matchMedia?.("(pointer: coarse)").matches) return null;
  return pipApi() ? "pip" : null;
}

// Every stylesheet of the page into the caption window: inline rules where
// readable, else the same <link> (cross-origin sheets can't be read)
function copyStyles(from: Document, to: Document) {
  for (const sheet of Array.from(from.styleSheets)) {
    try {
      const css = Array.from(sheet.cssRules, (r) => r.cssText).join("\n");
      const style = to.createElement("style");
      if (sheet.media.mediaText) style.media = sheet.media.mediaText;
      style.textContent = css;
      to.head.appendChild(style);
    } catch {
      if (!sheet.href) continue;
      const link = to.createElement("link");
      link.rel = "stylesheet";
      link.href = sheet.href;
      if (sheet.media.mediaText) link.media = sheet.media.mediaText;
      to.head.appendChild(link);
    }
  }
  // next/font and the theme put classes on <html> / <body>
  to.documentElement.className = from.documentElement.className;
  to.documentElement.lang = from.documentElement.lang;
  to.body.className = from.body.className;
}

function prepare(win: Window, kind: CaptionWindowKind, title: string) {
  const doc = win.document;
  doc.title = title;
  if (!doc.head.querySelector("meta[charset]")) {
    const meta = doc.createElement("meta");
    meta.setAttribute("charset", "utf-8");
    doc.head.prepend(meta);
  }
  copyStyles(document, doc);
  // Electron draws the window transparent: only the bar's own background
  // shows. A PiP window is always opaque, so it gets the bar's dark color.
  const bg = kind === "electron" ? "transparent" : "#0a0a0a";
  doc.documentElement.style.background = bg;
  doc.body.style.background = bg;
  doc.body.style.margin = "0";
  doc.body.style.overflow = "hidden";
  doc.documentElement.dataset.captionWindow = kind;
}

const noSubscribe = () => () => {};

// Open / close the caption window; `win` is the open one (render the overlay
// into it). Closing it by its own ✕ or the system's close button clears it.
export function useCaptionWindow(title: string) {
  const kind = useSyncExternalStore(noSubscribe, captionWindowKind, () => null);
  const [win, setWin] = useState<Window | null>(null);
  const winRef = useRef<Window | null>(null);
  const titleRef = useRef(title);
  useEffect(() => {
    titleRef.current = title;
  }, [title]);

  const forget = useCallback((w: Window) => {
    if (winRef.current !== w) return;
    winRef.current = null;
    setWin(null);
  }, []);

  const watch = useCallback(
    (w: Window) => {
      winRef.current = w;
      setWin(w);
      w.addEventListener("pagehide", () => forget(w), { once: true });
      // A popup can be closed without a pagehide reaching us (Electron
      // hiding it, a navigation): check now and then too
      const timer = window.setInterval(() => {
        if (w.closed || winRef.current !== w) {
          window.clearInterval(timer);
          forget(w);
        }
      }, 1000);
    },
    [forget]
  );

  const open = useCallback(async () => {
    if (!kind) return;
    const current = winRef.current;
    if (current && !current.closed) {
      current.focus();
      return;
    }
    if (kind === "electron") {
      // Synchronous, within the click
      const w = window.open("about:blank", ELECTRON_CAPTION_WINDOW_NAME, ELECTRON_FEATURES);
      if (!w) return;
      prepare(w, kind, titleRef.current);
      watch(w);
      return;
    }
    const api = pipApi();
    if (!api) return;
    // One PiP window per page: reuse it if something else left one open
    const w = api.window ?? (await api.requestWindow(PIP_SIZE));
    prepare(w, kind, titleRef.current);
    watch(w);
  }, [kind, watch]);

  const close = useCallback(() => {
    const w = winRef.current;
    winRef.current = null;
    setWin(null);
    if (w && !w.closed) w.close();
  }, []);

  const toggle = useCallback(() => (winRef.current ? close() : open().catch(() => {})), [close, open]);

  // The page goes away: so does its caption window (PiP does this itself,
  // a popup would stay with frozen captions)
  useEffect(() => {
    const onHide = () => {
      const w = winRef.current;
      if (w && !w.closed) w.close();
    };
    window.addEventListener("pagehide", onHide);
    return () => window.removeEventListener("pagehide", onHide);
  }, []);

  return { supported: kind !== null, kind, win, open, close, toggle };
}
