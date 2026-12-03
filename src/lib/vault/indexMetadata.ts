import { parseScopeInviteParam, scopeInviteParam, validVaultRoom, type ScopeConfig } from "@tik-choco/mistvault";
import { compare } from "./merge";
import { clampIndexTime } from "./metadata";
import type { VaultFolder } from "./checkpoint";
import type { HistoryEntry } from "../noteHistory";
import type { Folder, NoteMeta } from "../mistlib";

export const CONFIGS_KEY = "tc-note:vault-index-configs-v1";
export const ROTATIONS_KEY = "tc-note:vault-index-rotations-v1";
export const PENDING_ROTATIONS_KEY = "tc-note:vault-pending-rotations-v1";

export interface Rotation { oldRoomId: string; newRoomId: string; at: number }
export interface MigrationNote { note: NoteMeta; history: HistoryEntry[] }
export interface LocalRotation extends Rotation {
  previous?: VaultFolder;
  /** Immutable references to any v1 data already eligible for migration backup. */
  legacyMigration?: MigrationNote[];
}
export type IndexSetting = ScopeConfig & { hintAt?: number; hintVerified?: boolean };
export const validRoom = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id);

export function newerConfig(cfg: IndexSetting, previous?: IndexSetting): boolean {
  if (!previous) return true;
  if (cfg.rev !== previous.rev) return cfg.rev > previous.rev;
  if (cfg.rev > 0) return cfg.by > previous.by;
  if (!!cfg.hintVerified !== !!previous.hintVerified) return !!cfg.hintVerified;
  if ((cfg.hintAt ?? 0) !== (previous.hintAt ?? 0)) return (cfg.hintAt ?? 0) > (previous.hintAt ?? 0);
  return scopeInviteParam(cfg) < scopeInviteParam(previous);
}

export function scopeConfig(value: unknown, roomId: string): ScopeConfig {
  if (!value || typeof value !== "object") throw new Error("Invalid scope config");
  const { mode, room, rev, by } = value as ScopeConfig;
  if ((mode === "custom" ? !validVaultRoom(room) || room === roomId : (mode !== "auto" && mode !== "off") || room !== "") ||
      !Number.isSafeInteger(rev) || rev < 0 || typeof by !== "string" || !by || by.length > 128) {
    throw new Error("Invalid scope config");
  }
  return { mode, room, rev, by };
}

export function readScopeConfigs(storage = localStorage): Map<string, IndexSetting> {
  const configs = new Map<string, IndexSetting>(JSON.parse(storage.getItem(CONFIGS_KEY) ?? "[]"));
  // Older invite settings used a guest author and revision zero.
  for (const [room, cfg] of configs) if (cfg.rev === 0 && cfg.by) configs.set(room, { ...cfg, by: "" });
  return configs;
}

export function inviteHint(value: unknown, roomId: string, hintAt = 0, verified = false): IndexSetting | undefined {
  const setting = parseScopeInviteParam(value);
  return setting && setting.room !== roomId ? { ...setting, rev: 0, by: "", ...(hintAt && { hintAt }),
    ...(verified && setting.mode !== "off" && { hintVerified: true }) } : undefined;
}

export function indexConfig(cfg?: IndexSetting): Pick<VaultFolder, "cfg" | "hint" | "hintAt" | "hintVerified"> {
  if (!cfg) return {};
  return cfg.rev > 0 ? { cfg } : { hint: scopeInviteParam(cfg),
    ...(cfg.hintAt && { hintAt: cfg.hintAt }), ...(cfg.hintVerified && { hintVerified: true }) };
}

export function indexFolder(folder: Folder, baseline: number, lastEdit: number, cfg?: IndexSetting): VaultFolder {
  const contentAt = Math.max(lastEdit, folder.indexContentAt ?? 0);
  return { id: folder.id, roomId: folder.roomId!, name: folder.name, parentId: folder.parentId ?? null,
    shared: !!folder.shared, updatedAt: folder.updatedAt ?? baseline,
    ...(folder.createdAt !== undefined && { createdAt: folder.createdAt }), ...indexConfig(cfg),
    ...((contentAt || folder.authorVaultDefault || folder.indexContentAt !== undefined) && { contentAt }) };
}

export function confirmedRotations(storage = localStorage): Rotation[] {
  return JSON.parse(storage.getItem(ROTATIONS_KEY) ?? "[]");
}

export function pendingRotations(storage = localStorage): LocalRotation[] {
  return JSON.parse(storage.getItem(PENDING_ROTATIONS_KEY) ?? "[]");
}

export function readRotations(storage = localStorage): Rotation[] {
  return mergeRotations(confirmedRotations(storage), pendingRotations(storage));
}

export function roomRevoked(room: string, storage = localStorage): boolean {
  return readRotations(storage).some(rotation => rotation.oldRoomId === room);
}

export function mergeRotations(left: Rotation[], right: Rotation[]): Rotation[] {
  const rotations = new Map<string, Rotation>();
  for (const rotation of [...left, ...right]) {
    const previous = rotations.get(rotation.oldRoomId);
    if (!previous || rotation.at > previous.at ||
        (rotation.at === previous.at && rotation.newRoomId > previous.newRoomId)) {
      rotations.set(rotation.oldRoomId, rotation);
    }
  }
  return [...rotations.values()].sort((a, b) => compare(a.oldRoomId, b.oldRoomId));
}

export function parseRotations(value: unknown, ceiling: number): Rotation[] {
  if (!Array.isArray(value) || value.length > 50000) throw new Error("Invalid folder rotations");
  return value.map(item => {
    const { oldRoomId, newRoomId, at } = item ?? {};
    if (!validRoom(oldRoomId) || !validRoom(newRoomId) || oldRoomId === newRoomId) {
      throw new Error("Invalid folder rotation");
    }
    return { oldRoomId, newRoomId, at: clampIndexTime(at, ceiling) };
  });
}

// The live folder uses the destination immediately. The index advertises the
// original room ID until the last room in the chain has saved.
export function publicationRooms(pending: Rotation[]) {
  return rotationTargets(pending.map(r => ({ ...r, oldRoomId: r.newRoomId, newRoomId: r.oldRoomId })));
}

export function rotationTargets(rotations: Rotation[]): Map<string, string> {
  const edges = new Map(rotations.map(r => [r.oldRoomId, r.newRoomId]));
  // Resolve each path once. A cycle has no valid replacement room.
  const targets = new Map<string, string>();
  for (const start of edges.keys()) {
    const path = new Set<string>();
    let room = start;
    while (edges.has(room) && !targets.has(room)) {
      if (path.has(room)) throw new Error("Cyclic folder rotations");
      path.add(room);
      room = edges.get(room)!;
    }
    const target = targets.get(room) ?? room;
    for (const old of path) targets.set(old, target);
  }
  return targets;
}
