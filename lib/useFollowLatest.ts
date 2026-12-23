"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

// How far up someone scrolls before the view holds still, and how close to
// the end scrolling back down picks the latest up again (more than a line:
// the end keeps moving away while people talk)
const LEAVE_PX = 40;
const RETURN_PX = 100;

// A scrolling transcript that stays on the latest sentence. Only the reader
// scrolling up stops it — text growing never does, which "is it at the
// bottom right now?" can't tell apart. Scrolling back down near the end or
// `toLatest` (the button) resumes. The caller runs `follow` after new text
// and passes `onScroll` to the element.
export function useFollowLatest(ref: RefObject<HTMLElement | null>) {
  const [following, setFollowing] = useState(true);
  const followingRef = useRef(true);
  const followedTop = useRef(0); // where following last put the view
  const lastTop = useRef(0);

  const set = useCallback((value: boolean) => {
    followingRef.current = value;
    setFollowing(value);
  }, []);

  const onScroll = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const top = el.scrollTop;
    const gap = el.scrollHeight - top - el.clientHeight;
    const down = top > lastTop.current;
    lastTop.current = top;
    if (followingRef.current) {
      if (followedTop.current - top > LEAVE_PX && gap > LEAVE_PX) set(false);
    } else if (gap < 2 || (down && gap < RETURN_PX)) {
      set(true);
    }
  }, [ref, set]);

  const jump = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    // Instantly: a smooth scroll restarted on every update stutters, and
    // ends where the bottom was when it started
    el.scrollTop = el.scrollHeight;
    followedTop.current = lastTop.current = el.scrollTop;
  }, [ref]);

  const follow = useCallback(() => {
    // Doesn't look for a reader's scroll itself: old sentences dropped from
    // the top (presentation mode) move the position too. Scroll events
    // arrive before the frame's callbacks, so a real one is already known
    if (followingRef.current) jump();
  }, [jump]);

  const toLatest = useCallback(() => {
    set(true);
    jump();
  }, [set, jump]);

  // The panel resized, the phone turned: stay on the latest
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (followingRef.current) jump();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, jump]);

  return { following, follow, toLatest, onScroll };
}
