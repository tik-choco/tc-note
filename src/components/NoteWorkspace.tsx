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
  /** Shown inside a workspace window, which has no status bar. */
  docked?: boolean;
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
      <div class="note-stage">
        <div class="content-area" onClick={props.onCanvasClick}>
          {props.children}
          {/* Below the editor, so it can vanish on the first save without moving the text. */}
          {isFirstNote && onCreateFirstNote && (
            <NotesEmptyState
              noteCount={0}
              t={props.t}
              onCreateNote={onCreateFirstNote}
              onImportMarkdown={props.onImportMarkdown}
            />
          )}
          {!isFirstNote && (
            <BacklinksPanel noteId={props.activeId} notes={notes} onOpenNote={props.onOpenNote} />
          )}
        </div>
        {!isFirstNote && <OutlinePanel outline={props.outline} onJump={props.onJump} />}
      </div>
      {!props.docked && (
        <StatusBar
          isFirstNote={isFirstNote}
          activeMeta={props.activeMeta}
          markdownChars={props.markdownChars}
          collabPeers={props.collabPeers}
          onOpenShortcuts={props.onOpenShortcuts}
        />
      )}
    </>
  );
}
