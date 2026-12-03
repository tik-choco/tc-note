import { sha256, utf8 } from "@tik-choco/mistvault";
import { digest } from "lib0/hash/sha256";
import type { Folder } from "../mistlib";
import { TOMBSTONE_RETENTION_MS } from "./metadata";

export function scopeStateKey(room: string) {
  const hash = Array.from(digest(utf8(`tc-note\n${room}`)).subarray(0, 16), byte => byte.toString(16).padStart(2, "0")).join("");
  return `tc-vault:scope:tc-note:${hash}:v1`;
}

// Local work that must survive a reload or an unavailable provider.
export const MIGRATIONS_KEY = "tc-note:vault-migrating-folders-v2";
export const INDEX_PENDING_KEY = "tc-note:vault-pending-v1";
export const INDEX_PENDING_FOLDERS_KEY = "tc-note:vault-pending-folders-v1";
export const DELETIONS_KEY = "tc-note:vault-deleted-folders-v1";
export const RETIRED_KEY = "tc-note:retired-folders-v1";

export function migratingFolders(storage = localStorage): Set<string> {
  return new Set(JSON.parse(storage.getItem(MIGRATIONS_KEY) ?? "[]"));
}

export function indexPartsPending(id: string, storage = localStorage) {
  if (!storage.getItem(INDEX_PENDING_KEY)) return false;
  const ids = storage.getItem(INDEX_PENDING_FOLDERS_KEY) ?? storage.getItem(MIGRATIONS_KEY);
  return (JSON.parse(ids ?? "[]") as string[]).includes(id);
}

// Each running manager tracks successful head reads for its current provider.
export const folderRestoreChecks = new WeakMap<Storage, (room: string) => boolean>();

export function folderRestorePending(room?: string | null, storage = localStorage) {
  if (!room) return false;
  const migrating = migratingFolders(storage);
  if (migrating.size) {
    const folders: Folder[] = JSON.parse(storage.getItem("tc-note:folders") ?? "[]");
    if (folders.some(f => f.roomId === room && migrating.has(f.id))) return true;
  }
  return !!folderRestoreChecks.get(storage)?.(room);
}

export interface DeletedScope { id: string; roomId: string; at: number }

export function deletedScopes(storage = localStorage): DeletedScope[] {
  return JSON.parse(storage.getItem(DELETIONS_KEY) ?? "[]");
}

export interface RetiredFolder { folder: Folder; at: number }

export function retiredFolders(storage = localStorage): Map<string, RetiredFolder> {
  const entries: [string, RetiredFolder][] = JSON.parse(storage.getItem(RETIRED_KEY) ?? "[]");
  const outstanding = new Set(deletedScopes(storage).map(item => item.roomId));
  return new Map(entries.filter(([room, entry]) => outstanding.has(room) || entry.at >= Date.now() - TOMBSTONE_RETENTION_MS));
}

export async function folderPendingKey(room: string) {
  return `tc-note:folder-vault-pending:${(await sha256(utf8(room))).slice(0, 32)}:v1`;
}
