import { retainDepartures } from "./vault/transfers";
import type { Folder, NoteMeta } from "./mistlib";
import { type Tombstones } from "./vault/metadata";
import { MIGRATIONS_KEY, migratingFolders } from "./vault/folderLifecycle";

export const departureKey = (folderId: string) => `tc-note:departures:${folderId}`;
export const UNFILED_DEPARTURES = "tc-note:unfiled-departures";

export interface FolderRemovals extends Tombstones {
  /** Destination folder IDs convey membership only. Room secrets never travel with a move. */
  targets: Record<string, string>;
}

interface Departures extends FolderRemovals {
  /** This note previously belonged here, or a known source confirmed a move here. */
  members: Record<string, boolean>;
  backed: Record<string, number>;
  pendingBackup: Record<string, number>;
}

export function mergeFolderRemovals(into: FolderRemovals, source: FolderRemovals) {
  for (const [id, at] of Object.entries(source.notes)) {
    const target = source.targets[id] ?? "";
    if (at > (into.notes[id] ?? -1) || (at === into.notes[id] && target > (into.targets[id] ?? ""))) {
      into.notes[id] = at;
      if (target) into.targets[id] = target;
      else delete into.targets[id];
    }
  }
  for (const [id, at] of Object.entries(source.folders)) {
    into.folders[id] = Math.max(at, into.folders[id] ?? 0);
  }
}

export function folderNoteAdmission(old: NoteMeta | undefined, rootId: string,
  incoming: { updatedAt: number; membershipAt?: number }, journal: Departures, checkpointSourceRevision?: number) {
  if (!old || old.folderId === rootId || old.unfiledByFolderDeletion === rootId) return "merge";
  if (old.membershipAt !== undefined && (incoming.membershipAt ?? -1) < old.membershipAt)
    return "ignore";
  if (!old.folderId) {
    // A later body edit in the old room cannot undo an explicit move to Unfiled.
    // An older Unfiled copy with no such departure competes by note revision.
    const departed = journal.notes[old.id];
    if (departed !== undefined && (incoming.membershipAt ?? -1) <= departed) return "ignore";
  }
  // A destination checkpoint can confirm a later filing even while the source
  // checkpoint still carries its retained body. Include history in the revision.
  if (checkpointSourceRevision !== undefined && incoming.membershipAt !== undefined &&
      incoming.membershipAt > (old.membershipAt ?? -1) && incoming.updatedAt >= checkpointSourceRevision) return "move";
  if (!old.folderId) return incoming.updatedAt > old.updatedAt ? "merge" : "ignore";
  return incoming.membershipAt === undefined || incoming.membershipAt === old.membershipAt || journal.members[old.id] ? "merge" : "wait";
}

export function mergeNoteDeparture(journal: Departures, id: string, at: number, to: string | undefined,
  belongs: boolean, revision: number, deleted: Tombstones, authorize: (folderId: string) => void) {
  if (belongs) journal.members[id] = true;
  const previous = journal.notes[id] ?? -1;
  if (to && journal.members[id] && at >= previous) authorize(to);
  if (at > previous || (at === previous && (to ?? "") > (journal.targets[id] ?? ""))) {
    delete journal.backed[id];
    delete journal.pendingBackup[id];
    journal.notes[id] = at;
    if (to) journal.targets[id] = to;
    else delete journal.targets[id];
  }
  if (!belongs || revision > at) return false;
  deleted.notes[id] = Math.max(deleted.notes[id] ?? 0, to ? Math.max(0, at - 1) : at);
  return true;
}

export function readDepartures(folderId: string | null): Departures {
  return parseDepartures(localStorage.getItem(folderId === null ? UNFILED_DEPARTURES : departureKey(folderId)));
}

export function parseDepartures(raw: string | null): Departures {
  const value = JSON.parse(raw ?? "{}");
  return {
    targets: Object.assign(Object.create(null), value.targets),
    members: Object.assign(Object.create(null), value.members),
    backed: Object.assign(Object.create(null), value.backed),
    pendingBackup: Object.assign(Object.create(null), value.pendingBackup),
    notes: Object.assign(Object.create(null), value.notes),
    folders: Object.assign(Object.create(null), value.folders),
  };
}

// A move's old membership ends immediately before the destination revision.
// Keep that watermark even on devices which never learn the destination room.
export function recordDepartures(
  beforeNotes: NoteMeta[], notes: NoteMeta[], beforeFolders: Folder[], folders: Folder[], deleted: Tombstones,
): Record<string, string> {
  const updates = new Map<string | null, Departures>();
  const migrating = migratingFolders();
  const retained = retainDepartures(beforeNotes, notes, beforeFolders, migrating, deleted.notes);
  let migrationChanged = false;
  const remember = (scope: string | null, kind: keyof Tombstones, id: string, at: number) => {
    const value = updates.get(scope) ?? readDepartures(scope);
    value[kind][id] = Math.max(at, value[kind][id] ?? 0);
    updates.set(scope, value);
    return value;
  };
  const nextNotes = new Map(notes.map(n => [n.id, n]));
  for (const old of beforeNotes) {
    const next = nextNotes.get(old.id);
    const from = old.folderId ?? null;
    const to = next?.folderId ?? null;
    if (from !== to) {
      if (from && to && migrating.has(from) && !migrating.has(to)) {
        migrating.add(to);
        migrationChanged = true;
      }
      const at = next ? Math.max(old.updatedAt, (next.membershipAt ?? next.updatedAt) - 1) : deleted.notes[old.id];
      const journal = remember(from, "notes", old.id, at);
      journal.members[old.id] = true;
      if (journal.notes[old.id] === at) {
        delete journal.backed[old.id];
        delete journal.pendingBackup[old.id];
        if (to) journal.targets[old.id] = to;
        else delete journal.targets[old.id];
      }
    }
  }
  const nextFolders = new Map(folders.map(f => [f.id, f]));
  for (const old of beforeFolders) {
    const next = nextFolders.get(old.id);
    if (!next && migrating.delete(old.id)) migrationChanged = true;
    if (old.parentId && old.parentId !== next?.parentId) {
      remember(old.parentId, "folders", old.id, next ? next.updatedAt! - 1 : deleted.folders[old.id]);
    }
  }
  const values = Object.fromEntries([...updates].map(([scope, value]) =>
    [scope === null ? UNFILED_DEPARTURES : departureKey(scope), JSON.stringify(value)]));
  if (migrationChanged) values[MIGRATIONS_KEY] = JSON.stringify([...migrating]);
  return { ...values, ...retained };
}
