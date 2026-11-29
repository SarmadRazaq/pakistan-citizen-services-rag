"use client";

// Read-aloud: POST /audio/speech, play the result, one message at a time, cache per message+voice.
import { useCallback, useEffect, useRef, useState } from "react";

import { api } from "@/lib/client";
import type { VoiceName } from "@/lib/types";

export type SpeechState = { id: string; phase: "loading" | "playing" } | null;

export function useSpeech(voice: VoiceName) {
  const [state, setState] = useState<SpeechState>(null);
  const stateRef = useRef<SpeechState>(null);
  stateRef.current = state;
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const cache = useRef(new Map<string, string>());
  const seq = useRef(0);

  const stop = useCallback(() => {
    seq.current++;
    const a = audioRef.current;
    audioRef.current = null;
    a?.pause();
    setState(null);
  }, []);

  /** Start reading `text`, or stop if this message is already loading or playing. */
  const toggle = useCallback(
    async (id: string, text: string) => {
      if (stateRef.current?.id === id) return stop();
      stop();
      const mine = ++seq.current;
      setState({ id, phase: "loading" });
      try {
        const key = `${id}:${voice}`;
        let url = cache.current.get(key);
        if (!url) {
          const blob = await api.speech(text, voice);
          if (mine !== seq.current) return;
          url = URL.createObjectURL(blob);
          cache.current.set(key, url);
        }
        if (mine !== seq.current) return;
        const audio = new Audio(url);
        audioRef.current = audio;
        const done = () => {
          if (audioRef.current === audio) {
            audioRef.current = null;
            setState(null);
          }
        };
        audio.onended = done;
        audio.onerror = done;
        await audio.play();
        if (mine === seq.current) setState({ id, phase: "playing" });
      } catch (err) {
        if (mine === seq.current) setState(null);
        throw err;
      }
    },
    [stop, voice],
  );

  useEffect(() => {
    const urls = cache.current;
    return () => {
      audioRef.current?.pause();
      for (const u of urls.values()) URL.revokeObjectURL(u);
      urls.clear();
    };
  }, []);

  return { state, toggle, stop };
}
