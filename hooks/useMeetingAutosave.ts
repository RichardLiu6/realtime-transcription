"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { BilingualEntry, SpeakerInfo } from "@/types/bilingual";
import { toSavedEntry, type MeetingSettings } from "@/lib/meetings/types";
import type { RecordingsMode } from "@/hooks/useMeetingRecorder";
import { isNativeApp } from "@/lib/native/stt";
import { getLocale } from "@/lib/i18n";
import { useLiveApiAllowed } from "@/lib/useAiTerms";

// Saved meetings, text part: a meeting is created when a recording starts
// (the recorder needs its id) and every 30 s the finalized sentences that
// changed since the last save go to the server with the speakers, settings
// and duration. 新会议 (cleared transcript) ends it; the next recording
// starts a new one. Stop/start within a meeting continues the same one.

// 30 s, not 3 s (owner's call 2026-12-21: fewer database writes). Hiding the
// tab, stopping and leaving the page still save at once, so only a crash can
// lose up to this much.
const SAVE_INTERVAL_MS = 30_000;
// Accounts allowed to read their meetings while recorded (admin switch, see
// canUseLiveApi) also send the "live" heartbeat: a save at least this often
// while recording even when nothing changed, so the API / CLI know it is
// being recorded (the server counts it live for 75 s after the last one).
// Others send none. In the mobile app a page suspended in the background
// sends none: the meeting reads as not live until the page is back.
const HEARTBEAT_MS = SAVE_INTERVAL_MS;
const MAX_ENTRIES_PER_SAVE = 200;
// An untitled meeting gets a title written from its opening, once: after
// this much of it, or when the recording stops with a few sentences saved
// (the server never replaces a title the owner gave)
const TITLE_AFTER_MS = 3 * 60_000;
const TITLE_MIN_SENTENCES = 3;

export type SaveStatus = "off" | "saving" | "saved" | "error";

interface Options {
  entries: BilingualEntry[];
  speakers: Map<string, SpeakerInfo>;
  settings: MeetingSettings;
  recording: boolean;
}

export function useMeetingAutosave({ entries, speakers, settings, recording }: Options) {
  const [available, setAvailable] = useState(false);
  const [recordingsMode, setRecordingsMode] = useState<RecordingsMode | null>(null);
  const [meetingId, setMeetingId] = useState<string | null>(null);
  const [status, setStatus] = useState<SaveStatus>("off");

  useEffect(() => {
    fetch("/api/meetings/config")
      .then((r) => r.json())
      .then((d) => {
        setAvailable(!!d.available);
        // In the mobile app the microphone is native: no browser recording
        // of the meeting audio (yet)
        const mode = d.recordings === "blob" || d.recordings === "local" ? d.recordings : null;
        setRecordingsMode(isNativeApp() ? null : mode);
      })
      .catch(() => {});
  }, []);

  const liveAllowed = useLiveApiAllowed();
  const latest = useRef({ entries, speakers, settings, recording, liveAllowed });
  latest.current = { entries, speakers, settings, recording, liveAllowed };
  const titleAsked = useRef(new Set<string>());
  const creating = useRef(false);

  // A recording starts: open a meeting unless this transcript has one
  useEffect(() => {
    if (!available || !recording || meetingId || creating.current) return;
    creating.current = true;
    fetch("/api/meetings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ settings: latest.current.settings }),
    })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d) => {
        setMeetingId(d.id);
        setStatus("saved");
      })
      .catch(() => setStatus("error"))
      .finally(() => {
        creating.current = false;
      });
  }, [available, recording, meetingId]);

  // 新会议: a transcript that had sentences was cleared — this meeting is
  // done (a meeting is created before its first sentence, so an empty
  // transcript alone means nothing)
  const hadEntries = useRef(false);
  useEffect(() => {
    if (entries.length > 0) {
      hadEntries.current = true;
    } else if (hadEntries.current) {
      hadEntries.current = false;
      setMeetingId(null);
      setStatus("off");
    }
  }, [entries.length]);

  // What the server already has, for the current meeting
  const sent = useRef(new Map<string, BilingualEntry>());
  const sentMeta = useRef("");
  const lastSaved = useRef(0);
  // What the server was last told about the recording (live or not)
  const sentLive = useRef(false);
  const busy = useRef(false);

  // Ask for the automatic title once the opening is saved
  const maybeTitle = useCallback((id: string, durationMs: number) => {
    const opening = durationMs >= TITLE_AFTER_MS || !latest.current.recording;
    if (!opening || sent.current.size < TITLE_MIN_SENTENCES || titleAsked.current.has(id)) return;
    titleAsked.current.add(id);
    void fetch(`/api/meetings/${id}/title`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ uiLocale: getLocale() }),
    }).catch(() => titleAsked.current.delete(id));
  }, []);

  const save = useCallback(
    async (id: string, keepalive = false) => {
      if (busy.current) return;
      const { entries: current, speakers: sp, settings: st, recording, liveAllowed: allowed } = latest.current;
      // Only an account allowed to read it live says it is being recorded
      const live = recording && allowed;
      // Cleared by 新会议, or nothing said yet: no sentences or speakers to
      // save (an empty speaker list must not overwrite the saved one) — only
      // the live heartbeat / its end
      if (current.length === 0) {
        const due = live ? Date.now() - lastSaved.current >= HEARTBEAT_MS : sentLive.current;
        if (!due || busy.current) return;
        busy.current = true;
        try {
          const res = await fetch(`/api/meetings/${id}/entries`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ entries: [], live }),
            keepalive,
          });
          if (res.ok) {
            lastSaved.current = Date.now();
            sentLive.current = live;
          }
        } catch {
          // the next tick tries again
        } finally {
          busy.current = false;
        }
        return;
      }
      const changed = current.filter((e) => e.isFinal && e.originalText && sent.current.get(e.id) !== e);
      const batch = changed.slice(0, MAX_ENTRIES_PER_SAVE);
      const meta = {
        speakers: Array.from(sp.values()).map((s) => ({ id: s.id, label: s.label, color: s.color })),
        settings: st,
        durationMs: Math.max(0, ...current.map((e) => e.endMs || e.startMs || 0)),
        live,
      };
      const metaJson = JSON.stringify(meta);
      const heartbeatDue = live && Date.now() - lastSaved.current >= HEARTBEAT_MS;
      if (batch.length === 0 && metaJson === sentMeta.current && !heartbeatDue) return;
      busy.current = true;
      setStatus("saving");
      try {
        const res = await fetch(`/api/meetings/${id}/entries`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ entries: batch.map(toSavedEntry), ...meta }),
          keepalive,
        });
        if (!res.ok) throw new Error(String(res.status));
        for (const e of batch) sent.current.set(e.id, e);
        sentMeta.current = metaJson;
        lastSaved.current = Date.now();
        sentLive.current = live;
        setStatus(changed.length > batch.length ? "saving" : "saved");
        maybeTitle(id, meta.durationMs);
      } catch {
        // Not marked as sent: retried on the next tick
        setStatus("error");
      } finally {
        busy.current = false;
      }
    },
    [maybeTitle]
  );

  useEffect(() => {
    if (!meetingId) return;
    sent.current = new Map();
    sentMeta.current = "";
    lastSaved.current = 0;
    sentLive.current = false;
    const timer = setInterval(() => save(meetingId), SAVE_INTERVAL_MS);
    // The first heartbeat now rather than in 30 s (nothing is sent when
    // there is nothing to say)
    const first = setTimeout(() => save(meetingId), 2000);
    // Closing or reloading the tab: send what's left (small bodies only)
    const onHide = () => {
      if (document.visibilityState === "hidden") save(meetingId, true);
    };
    document.addEventListener("visibilitychange", onHide);
    return () => {
      clearInterval(timer);
      clearTimeout(first);
      document.removeEventListener("visibilitychange", onHide);
      // Leaving the page (in-app navigation): the last changes
      save(meetingId);
    };
  }, [meetingId, save]);

  // Recording stopped: save the last sentences now rather than in 30 s
  useEffect(() => {
    if (!recording && meetingId) {
      const t = setTimeout(() => {
        void save(meetingId).then(() => maybeTitle(meetingId, 0));
      }, 800);
      return () => clearTimeout(t);
    }
  }, [recording, meetingId, save, maybeTitle]);

  return { available, recordingsMode, meetingId, status };
}
