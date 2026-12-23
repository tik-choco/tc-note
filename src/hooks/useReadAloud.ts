import { useEffect, useRef, useState } from "preact/hooks";
import type { Language } from "../lib/appSettings";

interface SpeechSpan { page: number; start: number; end: number }
type Phase = "idle" | "loading" | "speaking" | "paused";

let stopCurrentReader: (() => void) | undefined;

function speechLanguage(text: string, fallback: Language): string {
  const sample = text.slice(0, 1000);
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(sample)) return "ja-JP";
  if (/\p{Script=Hangul}/u.test(sample)) return "ko-KR";
  if (/\p{Script=Han}/u.test(sample)) return fallback === "ja" ? "ja-JP" : fallback === "zh-TW" ? "zh-TW" : "zh-CN";
  if (/\p{Script=Cyrillic}/u.test(sample)) return "ru";
  if (/\p{Script=Arabic}/u.test(sample)) return "ar";
  if (/\p{Script=Devanagari}/u.test(sample)) return "hi";
  const latin = ["en", "es", "fr", "de", "pt"];
  const words = sample.toLowerCase().match(/\p{L}+/gu) ?? [];
  const markers = [
    /^(the|and|of|with|from|that)$/,
    /^(los|las|del|una|para|por|con|que)$/,
    /^(les|des|une|dans|pour|avec|est|qui)$/,
    /^(der|die|das|und|ist|mit|von|auf)$/,
    /^(dos|das|uma|com|não|pelo|para|que)$/,
  ];
  const scores = markers.map(pattern => words.filter(word => pattern.test(word)).length);
  const best = Math.max(...scores);
  return best >= 2 && scores.indexOf(best) === scores.lastIndexOf(best)
    ? latin[scores.indexOf(best)]
    : latin.includes(fallback) ? fallback : "en";
}

function* speechChunks(text: string, lang: string) {
  const sentences = new Intl.Segmenter(lang, { granularity: "sentence" }).segment(text);
  for (const { segment, index } of sentences) {
    for (let start = 0; start < segment.length;) {
      let end = Math.min(start + 220, segment.length);
      if (end < segment.length) {
        const space = segment.lastIndexOf(" ", end);
        if (space > start + 80) end = space + 1;
        if (/[\uD800-\uDBFF]/.test(segment[end - 1])) end--;
      }
      const text = segment.slice(start, end).replace(/[-\u00ad\u2010][^\S\n]*\n\s*(?=\p{L})/gu, "").replace(/\s+/g, " ").trim();
      if (text) yield { text, start: index + start, end: index + end };
      start = end;
    }
  }
}

export function useReadAloud(
  getPageText: (page: number) => string | Promise<string>,
  pages: number,
  language: Language,
  onError: () => void,
) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [highlight, setHighlight] = useState<SpeechSpan | null>(null);
  const stopRef = useRef<(() => void) | undefined>(undefined);
  const supported = typeof window !== "undefined" && !!window.speechSynthesis && "SpeechSynthesisUtterance" in window;
  useEffect(() => () => stopRef.current?.(), []);

  function start(first: number) {
    if (!supported) return;
    stopCurrentReader?.();
    const synth = window.speechSynthesis;
    let active = true;
    let utterance: SpeechSynthesisUtterance | undefined;
    let spoken = false;
    const stop = () => {
      if (!active) return;
      active = false;
      if (stopCurrentReader === stop) {
        stopCurrentReader = undefined;
        if (utterance) synth.cancel();
        if (synth.paused) synth.resume();
      }
      utterance = undefined;
      stopRef.current = undefined;
      setPhase("idle");
      setHighlight(null);
    };
    stopRef.current = stopCurrentReader = stop;
    setPhase("loading");

    const fail = () => {
      if (!active) return;
      stop();
      onError();
    };
    async function nextPage(page: number): Promise<void> {
      if (!active) return;
      for (; page <= pages && active; page++) {
        const result = getPageText(page);
        const text = typeof result === "string" ? result : await result;
        if (!active) return;
        if (!text.trim()) continue;
        const lang = speechLanguage(text, language);
        const voice = synth.getVoices().find(voice => voice.lang === lang) ??
          synth.getVoices().find(voice => voice.lang.split("-")[0] === lang.split("-")[0]);
        const chunks = speechChunks(text, lang);
        function speakNext() {
          if (!active) return;
          const chunk = chunks.next();
          if (chunk.done) {
            utterance = undefined;
            void nextPage(page + 1).catch(fail);
            return;
          }
          const { text, start, end } = chunk.value;
          const next = new SpeechSynthesisUtterance(text);
          next.lang = lang;
          if (voice) next.voice = voice;
          next.onstart = () => {
            if (active) setHighlight({ page, start, end });
          };
          next.onend = speakNext;
          next.onerror = fail;
          utterance = next;
          spoken = true;
          setPhase(synth.paused ? "paused" : "speaking");
          synth.speak(next);
        }
        speakNext();
        return;
      }
      if (!active) return;
      if (spoken) stop();
      else fail();
    }
    void nextPage(first).catch(fail);
  }

  function togglePause() {
    if (phase === "speaking") {
      window.speechSynthesis.pause();
      setPhase("paused");
    } else if (phase === "paused") {
      window.speechSynthesis.resume();
      setPhase("speaking");
    }
  }

  return { supported, phase, highlight, start, togglePause, stop: () => stopRef.current?.() };
}
