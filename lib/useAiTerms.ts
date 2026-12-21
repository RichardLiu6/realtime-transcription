"use client";

import { useSyncExternalStore } from "react";

// Whether this account may generate terms with AI (admin-granted, see
// canUseAiTerms). Read once from /api/auth/me and shared by every terms
// panel; false until known (and on the server).
let allowed = false;
// Reading meetings while recorded (canUseLiveApi): the autosave sends the
// live heartbeat only then
let liveApi = false;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

function load() {
  loading ??= fetch("/api/auth/me")
    .then((r) => r.json())
    .then((d) => {
      allowed = d?.aiTerms === true;
      liveApi = d?.liveApi === true;
      listeners.forEach((l) => l());
    })
    .catch(() => {});
}

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  load();
  return () => listeners.delete(onChange);
}

export function useAiTermsAllowed(): boolean {
  return useSyncExternalStore(subscribe, () => allowed, () => false);
}

export function useLiveApiAllowed(): boolean {
  return useSyncExternalStore(subscribe, () => liveApi, () => false);
}
