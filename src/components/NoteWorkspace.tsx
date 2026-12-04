import type { ComponentChildren, JSX } from "preact";
import type { PeerInfo } from "../lib/collab";
import type { TranslationKey } from "../lib/i18n";
import type { NoteMeta } from "../lib/mistlib";
import type { OutlineItem } from "../lib/outline";
import { BacklinksPanel } from "./BacklinksPanel";
import { NotesEmptyState } from "./NotesEmptyState";
import { OutlinePanel } from "./OutlinePanel";
import { StatusBar } from "./StatusBar";

export function NoteWorkspace(props: {
  children: ComponentChildren;
  notes: NoteMeta[];
  activeId: string;
  activeMeta: NoteMeta | undefined;
  outline: OutlineItem[];
  markdownChars: number;
  collabPeers: PeerInfo[];
  onOpenNote: (id: string) => void;
  onJump: (offset: number) => void;
  onCanvasClick: JSX.MouseEventHandler<HTMLDivElement>;
  onOpenShortcuts: () => void;
  onCreateFirstNote?: () => void;
  onImportMarkdown: () => void;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
}) {
  const { notes, onCreateFirstNote } = props;
  const isFirstNote = notes.length === 0;

  return (
    <>
      <div class="content-area" onClick={props.onCanvasClick}>
        {isFirstNote && onCreateFirstNote && (
          <NotesEmptyState
            noteCount={0}
            t={props.t}
            onCreateNote={onCreateFirstNote}
            onImportMarkdown={props.onImportMarkdown}
          />
        )}
        {props.children}
        {!isFirstNote && (
          <>
            <BacklinksPanel noteId={props.activeId} notes={notes} onOpenNote={props.onOpenNote} />
            <OutlinePanel outline={props.outline} onJump={props.onJump} />
          </>
        )}
      </div>
      <StatusBar
        isFirstNote={isFirstNote}
        activeMeta={props.activeMeta}
        markdownChars={props.markdownChars}
        collabPeers={props.collabPeers}
        onOpenShortcuts={props.onOpenShortcuts}
      />
    </>
  );
}
