import { departureKey, mergeFolderRemovals, parseDepartures, readDepartures, UNFILED_DEPARTURES } from "./folderDepartures";
import { MIGRATIONS_KEY, migratingFolders } from "./vault/folderLifecycle";
import { compare } from "./vault/merge";
import { nextTimestamp } from "./vault/metadata";
import { digest } from "lib0/hash/sha256";

interface Identity { id: string; roomId?: string | null; createdAt?: number }

// Move targets expose folder IDs to the source room. A suffix must not disclose
// the credential of the folder it identifies.
export function suffixedFolderId(id: string, room: string, reserved: ReadonlySet<string>) {
  const suffix = Array.from(digest(new TextEncoder().encode(room)).subarray(0, 16),
    byte => byte.toString(16).padStart(2, "0")).join("");
  const base = id.slice(0, 210) + "~" + suffix;
  let candidate = base;
  for (let n = 2; reserved.has(candidate); n++) candidate = base + "~" + n;
  return candidate;
}

export function compareFolderIdentity(a: Identity, b: Identity) {
  return (a.createdAt ?? 0) - (b.createdAt ?? 0) || compare(a.id, b.id);
}

export function folderAliases(folders: Identity[], redirects = new Map<string, string>()) {
  const canonical = new Map<string, Identity>();
  const roomOf = (room: string) => redirects.get(room) ?? room;
  const createdById = new Map<string, number>();
  for (const { id, createdAt } of folders) {
    if (createdAt !== undefined) createdById.set(id, Math.min(createdAt, createdById.get(id) ?? Infinity));
  }
  for (const folder of folders) {
    if (!folder.roomId) continue;
    const room = roomOf(folder.roomId);
    const identity = { ...folder, createdAt: createdById.get(folder.id) };
    const previous = canonical.get(room);
    if (!previous || compareFolderIdentity(identity, previous) < 0) canonical.set(room, identity);
  }
  const aliases = new Map<string, string>();
  for (const folder of folders) {
    const winner = folder.roomId && canonical.get(roomOf(folder.roomId));
    if (winner && winner.id !== folder.id) aliases.set(folder.id, winner.id);
  }
  return { aliases, canonical };
}

export function remapFolderJournals(aliases: ReadonlyMap<string, string>, folderIds: string[]) {
  const changes: Record<string, string | null> = {};
  if (!aliases.size) return changes;
  const mapId = (id: string) => aliases.get(id) ?? id;
  const merged = new Map<string | null, ReturnType<typeof readDepartures>>();
  for (const [from, to] of aliases) {
    const old = readDepartures(from);
    const target = merged.get(to) ?? (aliases.has(to) ? parseDepartures(null) : readDepartures(to));
    mergeFolderRemovals(target, old);
    Object.assign(target.members, old.members);
    changes[departureKey(from)] = null;
    merged.set(to, target);
  }
  for (const id of [null, ...folderIds]) {
    if ((id !== null && aliases.has(id)) || merged.has(id)) continue;
    const key = id === null ? UNFILED_DEPARTURES : departureKey(id);
    if (localStorage.getItem(key) !== null) merged.set(id, readDepartures(id));
  }
  for (const [id, journal] of merged) {
    journal.folders = Object.entries(journal.folders).reduce((acc, [child, at]) => {
      const key = mapId(child);
      if (key !== id) acc[key] = Math.max(at, acc[key] ?? 0);
      return acc;
    }, Object.create(null) as Record<string, number>);
    for (const [note, to] of Object.entries(journal.targets)) {
      const key = mapId(to);
      if (key === id) delete journal.targets[note];
      else journal.targets[note] = key;
    }
    const key = id === null ? UNFILED_DEPARTURES : departureKey(id);
    const value = JSON.stringify(journal);
    if (value !== localStorage.getItem(key)) changes[key] = value;
  }
  // Files and shared pages refer to folders too, and follow them to the new ID.
  const refile = <T>(key: string, change: (value: T) => T | null) => {
    const raw = localStorage.getItem(key);
    if (raw === null) return;
    let next: T | null = null;
    try { next = change(JSON.parse(raw) as T); } catch { /* An unreadable list has nothing to move. */ }
    if (next !== null) changes[key] = JSON.stringify(next);
  };
  refile<{ folderId: string | null; createdAt: number; updatedAt?: number }[]>("tc-note:files", files =>
    files.some(file => file.folderId && aliases.has(file.folderId)) ? files.map(file => file.folderId && aliases.has(file.folderId)
      ? { ...file, folderId: mapId(file.folderId), updatedAt: nextTimestamp(file.updatedAt ?? file.createdAt) } : file) : null);
  refile<Record<string, string>>("tc-note:page-shares", shares => Object.keys(shares).some(id => aliases.has(id))
    ? Object.fromEntries(Object.entries(shares).map(([id, note]) => [mapId(id), note])) : null);
  const migrating = migratingFolders();
  if ([...aliases.keys()].some(id => migrating.has(id))) {
    changes[MIGRATIONS_KEY] = JSON.stringify([...new Set([...migrating].map(mapId))]);
  }
  return changes;
}
