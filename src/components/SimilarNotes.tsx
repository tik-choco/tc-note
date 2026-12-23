import type { JSX } from "preact";
import { useEffect, useMemo, useState } from "preact/hooks";
import { useAppSettings, useT } from "../hooks/useAppSettings";
import { templateSettings } from "../lib/dailyNotes";
import type { Folder, NoteMeta } from "../lib/mistlib";
import { readNoteBodies } from "../lib/noteBodies";
import { rankSimilarNotes, similarCandidates } from "../lib/similarNotes";
import { Icon } from "./Icon";
import "../styles/similar-notes.css";

export interface SimilarNotesProps {
  noteId: string | null;
  title: string;
  content: string;
  notes: NoteMeta[];
  folders: Folder[];
  icons: Record<string, string>;
  onOpen(id: string, options: { newTab: boolean }): void;
}

type Candidate = NoteMeta & { content: string };

export function SimilarNotes({ noteId, title, content, notes, folders, icons, onOpen }: SimilarNotesProps) {
  const t = useT();
  const { language } = useAppSettings();
  const { folderId } = templateSettings.use();
  const [corpus, setCorpus] = useState<{ noteId: string; documents: Candidate[] }>();
  const [result, setResult] = useState<{ noteId: string; matches: { note: Candidate; score: number }[] }>();
  const dateFormat = useMemo(() => new Intl.DateTimeFormat(language, { month: "numeric", day: "numeric" }), [language]);
  const percentFormat = useMemo(() => new Intl.NumberFormat(language, { style: "percent" }), [language]);

  useEffect(() => {
    if (noteId === null) return;
    const controller = new AbortController();
    const candidates = similarCandidates(notes, folders, noteId);
    void readNoteBodies(candidates, controller.signal).then(bodies => {
      if (controller.signal.aborted) return;
      const documents = candidates.flatMap(note => {
        const body = bodies.get(note.id);
        return body === undefined ? [] : [{ ...note, content: body }];
      });
      setCorpus({ noteId, documents });
    });
    return () => controller.abort();
  }, [noteId, notes, folders, folderId]);

  useEffect(() => {
    if (noteId === null || corpus?.noteId !== noteId) return;
    const timer = setTimeout(() => {
      setResult({ noteId, matches: rankSimilarNotes({ title, content }, corpus.documents) });
    }, 600);
    return () => clearTimeout(timer);
  }, [noteId, title, content, corpus]);

  const matches = noteId !== null && result?.noteId === noteId ? result.matches : undefined;
  const open = (id: string, event: JSX.TargetedMouseEvent<HTMLButtonElement>) => {
    if (event.type === "auxclick" && event.button !== 1) return;
    event.preventDefault();
    onOpen(id, { newTab: event.button === 1 || event.ctrlKey || event.metaKey });
  };

  return (
    <div class="similar-notes" aria-busy={noteId !== null && !matches}
      onMouseDown={event => { if (event.button === 1) event.preventDefault(); }}>
      {(noteId === null || matches?.length === 0) && <p class="similar-notes-empty">{t("related.empty")}</p>}
      {!!matches?.length && (
        <ul class="similar-notes-list">
          {matches.map(({ note, score }) => {
            const label = note.title || t("pageTitle.placeholder");
            const date = new Date(note.updatedAt);
            const icon = Object.hasOwn(icons, note.id) ? icons[note.id] : undefined;
            return (
              <li key={note.id}>
                <button type="button" class="similar-notes-row" title={label}
                  onClick={event => open(note.id, event)} onAuxClick={event => open(note.id, event)}>
                  <span class="similar-notes-icon" aria-hidden="true">{icon || <Icon name="note" size={15} />}</span>
                  <span class="similar-notes-title">{label}</span>
                  <span class="similar-notes-score">{percentFormat.format(score)}</span>
                  <time class="similar-notes-date" dateTime={date.toISOString()}>{dateFormat.format(date)}</time>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
