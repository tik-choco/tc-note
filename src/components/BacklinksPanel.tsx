import { useEffect, useState } from "preact/hooks";
import { useT } from "../hooks/useAppSettings";
import { loadNote, type NoteMeta } from "../lib/mistlib";
import { extractWikiLinks, indexBacklinks } from "../lib/wikiLinks";

export function BacklinksPanel(props: {
  noteId: string;
  notes: NoteMeta[];
  onOpenNote: (id: string) => void;
}) {
  const { noteId, notes, onOpenNote } = props;
  const t = useT();
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<{ notes: NoteMeta[]; index: Map<string, string[]>; incomplete: boolean }>();

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void Promise.allSettled(notes.map(async (note) => ({
      id: note.id,
      targets: extractWikiLinks(await loadNote(note.id)).map((link) => link.target),
    }))).then((sources) => {
      if (cancelled) return;
      const available = sources.flatMap((source) => source.status === "fulfilled" ? [source.value] : []);
      setResult({ notes, index: indexBacklinks(notes, available), incomplete: available.length !== notes.length });
    });
    return () => { cancelled = true; };
  }, [open, notes]);

  const current = result?.notes === notes ? result : undefined;
  const ids = new Set(current?.index.get(noteId));
  const matches = notes.filter((note) => ids.has(note.id));

  return (
    <details class="backlinks-panel" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{t("wiki.backlinks")}</summary>
      {open && <div aria-live="polite">
        {!current && <p>{t("globalSearch.loading")}</p>}
        {current?.incomplete && <p>{t("wiki.incomplete")}</p>}
        {current && !current.incomplete && matches.length === 0 && <p>{t("wiki.noBacklinks")}</p>}
        {matches.length > 0 && <ul>
          {matches.map((note) => (
            <li key={note.id}>
              <button type="button" class="wiki-link" onClick={() => onOpenNote(note.id)}>
                {note.title || t("pageTitle.placeholder")}
              </button>
            </li>
          ))}
        </ul>}
      </div>}
    </details>
  );
}
