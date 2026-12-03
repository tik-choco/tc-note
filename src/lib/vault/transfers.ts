import { loadAppState, stableStringify } from "@tik-choco/mistvault";
import { departureKey, parseDepartures } from "../folderDepartures";
import type { Folder, NoteMeta } from "../mistlib";
import { listVersions, type HistoryEntry } from "../noteHistory";
import type { VaultFolder, VaultState } from "./checkpoint";
import { confirmedRotations, indexConfig, inviteHint, mergeRotations, pendingRotations, PENDING_ROTATIONS_KEY, ROTATIONS_KEY, rotationTargets, type IndexSetting } from "./indexMetadata";
import { indexPartsPending, MIGRATIONS_KEY, scopeStateKey } from "./folderLifecycle";
import { writeStores } from "./storage";

// Bodies and attachments are immutable blobs. Pin their original references so
// a subsequent private edit cannot change the copy still carried by the source.
export const TRANSFERS_KEY = "tc-note:vault-transfers-v1";
export const LOCATIONS_KEY = "tc-note:vault-checkpoint-locations-v1";
export const INDEX_NOTES_KEY = "tc-note:vault-index-note-ids-v1";

interface RetainedNote {
  source: string | null;
  note: NoteMeta;
  history: HistoryEntry[];
  departureAt: number;
  to: string | null;
}

export function retainedNotes(storage = localStorage): RetainedNote[] {
  return JSON.parse(storage.getItem(TRANSFERS_KEY) ?? "[]");
}

export function checkpointLocations(storage = localStorage): Map<string, ReturnType<typeof indexConfig>> {
  return new Map(JSON.parse(storage.getItem(LOCATIONS_KEY) ?? "[]"));
}

// Already-installed devices can have a saved folder head from before location
// receipts were recorded. Its watermark belongs to one resolved provider room.
export function importCheckpointLocations(rooms: string[], storage: Storage) {
  if (storage.getItem(LOCATIONS_KEY) !== null) return;
  const locations = checkpointLocations(storage);
  for (const room of rooms) {
    if (locations.has(room)) continue;
    let saved;
    try { saved = JSON.parse(storage.getItem(scopeStateKey(room)) ?? "null"); } catch { continue; }
    const provider = saved?.scope?.split("\n")[1];
    if (!provider || !saved.lastSeq || !saved.lastHash || saved.omitted?.length) continue;
    const cfg = saved.cfg as IndexSetting | undefined;
    const setting = cfg?.by && cfg.rev > 0 && (cfg.mode === "auto" || cfg.mode === "custom" && cfg.room === provider)
      ? cfg : inviteHint("c:" + provider, room, 0, !!saved.restoredAt);
    if (!setting) continue;
    locations.set(room, indexConfig(setting));
  }
  storage.setItem(LOCATIONS_KEY, JSON.stringify([...locations]));
}

export function retainDepartures(before: NoteMeta[], notes: NoteMeta[], folders: Folder[], migrating: Set<string>,
  deleted: Record<string, number>): Record<string, string> {
  const next = new Map(notes.map(n => [n.id, n]));
  const changed = before.filter(n => next.get(n.id)?.folderId !== n.folderId);
  if (!changed.length) return {};
  const original = retainedNotes();
  let held = [...original];
  const localFolders: Folder[] = JSON.parse(localStorage.getItem("tc-note:folders") ?? "[]");
  const rooms = new Map([...localFolders, ...folders].map(f => [f.id, f.roomId]));
  const known = localStorage.getItem(INDEX_NOTES_KEY);
  const indexIds: Set<string> | null = known === null ? null : new Set(JSON.parse(known));
  for (const old of changed) {
    const current = next.get(old.id);
    if (!current) {
      if ((deleted[old.id] ?? -1) >= old.updatedAt) held = held.filter(item => item.note.id !== old.id);
      continue;
    }
    const destination = current.folderId === null ? null : rooms.get(current.folderId);
    held = held.filter(item => item.note.id !== old.id || item.source !== destination);
    const sources: (string | null)[] = [];
    const room = old.folderId && rooms.get(old.folderId);
    if (room) sources.push(room);
    const inIndex = old.folderId ? migrating.has(old.folderId) : (indexIds?.has(old.id) ?? !!loadAppState("tc-note").lastSeq);
    if (inIndex) sources.push(null);
    for (const source of sources) {
      if (source === destination || held.some(item => item.source === source && item.note.id === old.id)) continue;
      const departureAt = Math.max(old.updatedAt, (current.membershipAt ?? current.updatedAt) - 1);
      held.push({ source, note: old, history: listVersions(old.id), departureAt, to: current.folderId });
    }
  }
  const encoded = JSON.stringify(held);
  return encoded === JSON.stringify(original) ? {} : { [TRANSFERS_KEY]: encoded };
}

// A source-only peer still removes the note from its live list immediately.
export function receiveDeparture(room: string, id: string, at: number, to: string | null, backed: boolean,
  old?: NoteMeta): Record<string, string> {
  const held = retainedNotes();
  const prior = held.find(item => item.source === room && item.note.id === id);
  if (backed) {
    if (prior && prior.departureAt <= at) return { [TRANSFERS_KEY]: JSON.stringify(held.filter(item => item !== prior)) };
  } else if (old || prior) {
    if (prior && prior.departureAt >= at) return {};
    const copy = prior ?? { source: room, note: old!, history: listVersions(id) };
    return { [TRANSFERS_KEY]: JSON.stringify([...held.filter(item => item !== prior), { ...copy, departureAt: at, to }]) };
  }
  return {};
}

// Include in-flight snapshots: a move may happen between reading Unfiled and
// receiving the provider response. A successful save narrows the set again.
export function offeredIndex(state: VaultState, storage: Storage) {
  const key = storage.getItem(INDEX_NOTES_KEY);
  if (key === null && loadAppState("tc-note", storage).lastSeq) return;
  const ids = new Set<string>(JSON.parse(key ?? "[]"));
  for (const n of state.notes) ids.add(n.id);
  writeStores({ [INDEX_NOTES_KEY]: JSON.stringify([...ids]) }, false, storage);
}

export type IndexReceipt = (state: VaultState) => void;
export const indexReceipts = new WeakMap<Storage, IndexReceipt>();

/** Release only copies whose current destination membership is in this checkpoint. */
export function acknowledgeCheckpoint(room: string | null, checkpoint: VaultState, storage: Storage,
  config?: IndexSetting, afterRestore?: VaultState): boolean {
  const held = retainedNotes(storage);
  const folders: Folder[] = JSON.parse(storage.getItem("tc-note:folders") ?? "[]");
  const notes: NoteMeta[] = JSON.parse(storage.getItem("tc-note:index") ?? "[]");
  const owners = new Map(folders.map(f => [f.id, f.roomId]));
  const current = new Map(notes.map(n => [n.id, n]));
  const saved = new Map(checkpoint.notes.map(n => [n.id, n]));
  const complete = !afterRestore || stableStringify(afterRestore) === stableStringify(checkpoint);
  // An unrelated local edit can keep the folder dirty while the remote head
  // already contains the exact moved note, including its body and history.
  const merged = complete ? undefined : new Map(afterRestore.notes.map(n => [n.id, n]));
  function contains(note: NoteMeta) {
    const copy = saved.get(note.id);
    return copy && copy.folderId === note.folderId && copy.membershipAt === note.membershipAt && copy.updatedAt >= note.updatedAt &&
      (!merged || merged.has(note.id) && stableStringify(merged.get(note.id)) === stableStringify(copy));
  }
  const remaining = held.filter(item => {
    const note = current.get(item.note.id);
    if (!note || !contains(note)) return true;
    return (note.folderId === null ? null : owners.get(note.folderId)) !== room;
  });
  const changes: Record<string, string> = {};
  if (remaining.length !== held.length) {
    changes[TRANSFERS_KEY] = JSON.stringify(remaining);
    const keep = new Set(remaining);
    const journals = new Map<string, ReturnType<typeof parseDepartures>>();
    for (const item of held) {
      if (keep.has(item) || !item.source || !item.note.folderId) continue;
      const folderId = folders.find(f => f.roomId === item.source)?.id ?? item.note.folderId;
      const journal = journals.get(folderId) ?? parseDepartures(storage.getItem(departureKey(folderId)));
      if (journal.notes[item.note.id] !== item.departureAt || (journal.targets[item.note.id] ?? null) !== item.to) continue;
      journal.backed[item.note.id] = item.departureAt;
      delete journal.pendingBackup[item.note.id];
      journals.set(folderId, journal);
    }
    for (const [id, journal] of journals) changes[departureKey(id)] = JSON.stringify(journal);
  }
  const root = folders.find(f => f.roomId === room);
  if (complete && root && room && checkpoint.rootId === root.id && checkpoint.folders.some(f => f.id === root.id && f.roomId === room) &&
      !indexPartsPending(root.id, storage) && notes.every(n => n.folderId !== root.id || contains(n))) {
    if (config) {
      const locations = checkpointLocations(storage);
      const previous = locations.get(room);
      const setting = previous?.cfg ?? inviteHint(previous?.hint, room);
      const location = indexConfig(config);
      // A first restore can discover a backup. Replacing an already published
      // provider requires a save receipt for the complete folder at the new one.
      if ((!afterRestore || !previous || setting?.mode === config.mode && setting.room === config.room) &&
          JSON.stringify(previous) !== JSON.stringify(location)) {
        locations.set(room, location);
        changes[LOCATIONS_KEY] = JSON.stringify([...locations]);
      }
    }
    const migrating = new Set<string>(JSON.parse(storage.getItem(MIGRATIONS_KEY) ?? "[]"));
    if (migrating.delete(root.id)) changes[MIGRATIONS_KEY] = JSON.stringify([...migrating]);
    const pending = pendingRotations(storage);
    const targets = rotationTargets(pending);
    const completed = pending.filter(edge => targets.get(edge.oldRoomId) === room);
    if (completed.length) {
      changes[ROTATIONS_KEY] = JSON.stringify(mergeRotations(confirmedRotations(storage),
        completed.map(({ oldRoomId, newRoomId, at }) => ({ oldRoomId, newRoomId, at }))));
      changes[PENDING_ROTATIONS_KEY] = JSON.stringify(pending.filter(edge => !completed.includes(edge)));
    }
  }
  const changed = Object.keys(changes).length > 0;
  if (room === null) changes[INDEX_NOTES_KEY] = JSON.stringify([...saved.keys()]);
  writeStores(changes, false, storage);
  if (room === null) indexReceipts.get(storage)?.(checkpoint);
  return changed;
}

export function publishedFolder(folder: VaultFolder, locations: ReturnType<typeof checkpointLocations>, migrating: boolean) {
  const { cfg, hint, hintAt, hintVerified, roomId, ...meta } = folder;
  const location = roomId && locations.get(roomId);
  if (location) return { ...meta, roomId, ...location };
  // Legacy notes still in the personal slot need their folder metadata even
  // when its new provider has never accepted a checkpoint.
  return migrating ? meta : undefined;
}
