"use client";

// Keep a scroll container pinned to its bottom while content grows, until the user scrolls up.
import { useCallback, useEffect, useRef, useState } from "react";

const NEAR_PX = 80;

export function useStickToBottom() {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const lastTop = useRef(0);
  const [atBottom, setAtBottom] = useState(true);

  const onScroll = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_PX;
    // Content growing under a pinned view fires no upward movement; only the user scrolling up
    // (scrollTop going down in value) lets go of the bottom.
    const movedUp = el.scrollTop < lastTop.current - 1;
    lastTop.current = el.scrollTop;
    if (near) {
      stick.current = true;
      setAtBottom(true);
    } else if (movedUp) {
      stick.current = false;
      setAtBottom(false);
    }
  }, []);

  /** Scroll down and keep following the content. */
  const scrollToBottom = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    stick.current = true;
    setAtBottom(true);
    el.scrollTop = el.scrollHeight;
    lastTop.current = el.scrollTop;
  }, []);

  useEffect(() => {
    const content = contentRef.current;
    const el = scrollerRef.current;
    if (!content || !el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (stick.current) {
        el.scrollTop = el.scrollHeight;
        lastTop.current = el.scrollTop;
      }
    });
    ro.observe(content);
    return () => ro.disconnect();
  }, []);

  return { scrollerRef, contentRef, atBottom, onScroll, scrollToBottom };
}
