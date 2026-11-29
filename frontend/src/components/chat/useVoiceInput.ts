"use client";

// Voice input: MediaRecorder -> POST /audio/transcribe -> text for the composer (never auto-sent).
import { useCallback, useEffect, useRef, useState } from "react";

import { api } from "@/lib/client";
import { ApiError } from "@/lib/problem";

export const MAX_RECORDING_S = 60;
export type VoicePhase = "idle" | "starting" | "recording" | "transcribing";

const MIME_CANDIDATES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];

function pickMime(): string | undefined {
  return MIME_CANDIDATES.find((m) => MediaRecorder.isTypeSupported(m));
}

function micError(err: unknown): string {
  const name = err instanceof DOMException ? err.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Microphone access is blocked. Allow it in your browser's site settings, then try again.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No microphone was found on this device.";
  if (name === "NotReadableError") return "The microphone is in use by another app.";
  return "Could not start the microphone.";
}

export function useVoiceInput({ onText, language }: { onText: (text: string) => void; language?: "en" | "ur" }) {
  const [phase, setPhase] = useState<VoicePhase>("idle");
  const [elapsed, setElapsed] = useState(0);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const stream = useRef<MediaStream | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const audioCtx = useRef<AudioContext | null>(null);
  const timer = useRef<number | null>(null);
  const meter = useRef<number | null>(null);
  const cancelled = useRef(false);
  const startedAt = useRef(0);
  const onTextRef = useRef(onText);
  onTextRef.current = onText;
  const langRef = useRef(language);
  langRef.current = language;

  const release = useCallback(() => {
    if (timer.current) window.clearInterval(timer.current);
    if (meter.current) window.clearInterval(meter.current);
    timer.current = meter.current = null;
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    void audioCtx.current?.close().catch(() => {});
    audioCtx.current = null;
    setLevel(0);
  }, []);

  const finish = useCallback(
    async (mime: string) => {
      release();
      const seconds = (Date.now() - startedAt.current) / 1000;
      const blob = new Blob(chunks.current, { type: mime });
      chunks.current = [];
      recorder.current = null;
      if (cancelled.current) return setPhase("idle");
      if (seconds < 0.6 || blob.size === 0) {
        setError("That recording was too short. Hold on a little longer and try again.");
        return setPhase("idle");
      }
      setPhase("transcribing");
      try {
        const { text } = await api.transcribe(blob, langRef.current);
        if (!text.trim()) setError("No speech was detected. Try again closer to the microphone.");
        else onTextRef.current(text.trim());
      } catch (err) {
        setError(err instanceof ApiError ? `${err.title}${err.detail && err.detail !== err.title ? `: ${err.detail}` : ""}` : "Transcription failed.");
      }
      setPhase("idle");
    },
    [release],
  );

  const stop = useCallback(() => {
    if (recorder.current?.state === "recording") recorder.current.stop();
  }, []);

  const cancel = useCallback(() => {
    cancelled.current = true;
    if (recorder.current?.state === "recording") recorder.current.stop();
    else {
      release();
      setPhase("idle");
    }
  }, [release]);

  const start = useCallback(async () => {
    setError(null);
    if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setError("Voice input is not supported in this browser, or the page is not on a secure connection. Type your question instead.");
      return;
    }
    setPhase("starting");
    cancelled.current = false;
    let s: MediaStream;
    try {
      s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (err) {
      setError(micError(err));
      setPhase("idle");
      return;
    }
    stream.current = s;
    try {
      const mime = pickMime();
      const rec = new MediaRecorder(s, mime ? { mimeType: mime } : undefined);
      recorder.current = rec;
      chunks.current = [];
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.current.push(e.data);
      };
      rec.onstop = () => void finish(rec.mimeType || mime || "audio/webm");
      rec.onerror = () => {
        setError("The recording failed.");
        cancel();
      };

      // Level meter: RMS of the live waveform.
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (Ctx) {
        const ctx = new Ctx();
        audioCtx.current = ctx;
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        ctx.createMediaStreamSource(s).connect(analyser);
        const buf = new Uint8Array(analyser.fftSize);
        meter.current = window.setInterval(() => {
          analyser.getByteTimeDomainData(buf);
          let sum = 0;
          for (const v of buf) sum += ((v - 128) / 128) ** 2;
          setLevel(Math.min(1, Math.sqrt(sum / buf.length) * 3.2));
        }, 80);
      }

      startedAt.current = Date.now();
      setElapsed(0);
      rec.start(250);
      setPhase("recording");
      timer.current = window.setInterval(() => {
        const sec = Math.floor((Date.now() - startedAt.current) / 1000);
        setElapsed(sec);
        if (sec >= MAX_RECORDING_S) stop();
      }, 250);
    } catch {
      release();
      setError("Could not start recording in this browser.");
      setPhase("idle");
    }
  }, [cancel, finish, release, stop]);

  useEffect(
    () => () => {
      cancelled.current = true;
      if (recorder.current?.state === "recording") recorder.current.stop();
      release();
    },
    [release],
  );

  return { phase, elapsed, level, error, clearError: () => setError(null), start, stop, cancel };
}
