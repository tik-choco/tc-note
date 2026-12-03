import { isAppSettings, type AppSettingsRevision } from "../appSettings";
import { compare, mergeRecords } from "./merge";
import { clampIndexTime, emptyTombstones, validTimestamp, type Tombstones } from "./metadata";
import { listParts } from "./parts";
import { compareFolderIdentity, folderAliases, suffixedFolderId } from "../folderIdentity";
import { folderSurvivesDeletion, latestNoteEdits } from "./folderDeletion";
import { indexConfig, inviteHint, mergeRotations, newerConfig, parseRotations, rotationTargets, scopeConfig, validRoom, type IndexSetting, type Rotation } from "./indexMetadata";
import type { ScopeConfig } from "@tik-choco/mistvault";

export const LEGACY_SCHEMA = "tc-note/vault/1";
export const INDEX_SCHEMA = "tc-note/vault/2";
export const SCOPE_SCHEMA = "tc-note/folder-vault/1";
export const MAX_RECORDS = 10000;
const MAX_TOMBSTONES = 50000;
export const MAX_VERSIONS = 50000;
export const MAX_TEXT = 32 * 1024 * 1024;
export const MAX_TOTAL = 128 * 1024 * 1024;

export interface VaultVersion {
  at: number;
  markdown: string;
}

export interface VaultNote {
  id: string;
  title: string;
  markdown: string;
  folderId: string | null;
  membershipAt?: number;
  favorite: boolean;
  updatedAt: number;
  history: VaultVersion[];
  encoding?: "parts-v1";
  unfiledByFolderDeletion?: string;
}

export interface VaultFolder {
  id: string;
  name: string;
  parentId: string | null;
  updatedAt: number;
  roomId?: string;
  shared?: boolean;
  createdAt?: number;
  cfg?: ScopeConfig;
  hint?: string;
  hintAt?: number;
  hintVerified?: boolean;
  contentAt?: number;
}

export interface VaultState {
  schema: typeof LEGACY_SCHEMA | typeof INDEX_SCHEMA | typeof SCOPE_SCHEMA;
  notes: VaultNote[];
  folders: VaultFolder[];
  tombstones: Tombstones;
  settings?: AppSettingsRevision | null;
  rootId?: string;
  provisional?: boolean;
  moves?: Record<string, string>;
  /** V2 recovery copies stay in the personal slot until these folder saves are acknowledged. */
  migrationFolders?: string[];
  rotations?: Rotation[];
}

export function object(value: unknown, keys: string[]): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid vault object");
  const result = value as Record<string, unknown>;
  const actual = Object.keys(result);
  if (actual.length !== keys.length || keys.some((key) => !Object.hasOwn(result, key))) {
    throw new Error("Invalid vault fields");
  }
  return result;
}

export function string(value: unknown, max: number, allowEmpty = true): string {
  if (typeof value !== "string" || value.length > max || (!allowEmpty && !value.length)) {
    throw new Error("Invalid vault string");
  }
  return value;
}

export function id(value: unknown): string {
  return string(value, 256, false);
}

function nullableId(value: unknown): string | null {
  return value === null ? null : id(value);
}

export function timestamp(value: unknown, ceiling = Infinity): number {
  if (!validTimestamp(value, ceiling)) throw new Error("Invalid vault timestamp");
  return value;
}

function parseTombstones(value: unknown, stamp: (value: unknown) => number): Tombstones {
  const raw = object(value, ["notes", "folders"]);
  const result = emptyTombstones();
  for (const kind of ["notes", "folders"] as const) {
    const items = raw[kind];
    if (!items || typeof items !== "object" || Array.isArray(items)) throw new Error("Invalid vault tombstones");
    const entries = Object.entries(items);
    if (entries.length > MAX_TOMBSTONES) throw new Error("Too many vault tombstones");
    for (const [key, at] of entries.sort(([a], [b]) => compare(a, b))) result[kind][id(key)] = stamp(at);
  }
  return result;
}

function parseMoves(value: unknown, rootId: string, deleted: Record<string, number>): Record<string, string> {
  const moves: Record<string, string> = Object.create(null);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid folder moves");
  for (const [key, to] of Object.entries(value).sort(([a], [b]) => compare(a, b))) {
    if (!Object.hasOwn(deleted, key) || to === rootId) throw new Error("Invalid note move");
    moves[key] = id(to);
  }
  return moves;
}

export function parseState(value: unknown, ceiling = Infinity): VaultState {
  const schema = (value as VaultState | null)?.schema;
  const scoped = schema === SCOPE_SCHEMA;
  const legacy = schema === LEGACY_SCHEMA;
  const index = schema === INDEX_SCHEMA;
  const stamp = (value: unknown) => index ? clampIndexTime(value, ceiling) : timestamp(value, ceiling);
  const root = object(value, ["schema", "notes", "folders", "tombstones",
    ...(scoped ? ["rootId", "moves", "provisional"] : legacy ? [] : ["settings"]),
    ...(index ? ["migrationFolders", "rotations"].filter(key => Object.hasOwn(value as object, key)) : [])]);
  if ((!legacy && !scoped && schema !== INDEX_SCHEMA) || !Array.isArray(root.notes) || !Array.isArray(root.folders) ||
      root.notes.length > MAX_RECORDS || root.folders.length > MAX_RECORDS) {
    throw new Error("Invalid vault state");
  }
  let total = 0;
  let versionCount = 0;
  const count = (text: string): string => {
    total += text.length;
    if (total > MAX_TOTAL) throw new Error("Vault state is too large");
    return text;
  };
  const notes: VaultNote[] = root.notes.map((value): VaultNote => {
    const encoded = value !== null && typeof value === "object" && Object.hasOwn(value, "encoding");
    const unfiled = index && value !== null && typeof value === "object" && Object.hasOwn(value, "unfiledByFolderDeletion");
    const note = object(value, ["id", "title", "markdown", "folderId", "favorite", "updatedAt", "history",
      ...(encoded ? ["encoding"] : []), ...(unfiled ? ["unfiledByFolderDeletion"] : []),
      ...(value && Object.hasOwn(value, "membershipAt") ? ["membershipAt"] : [])]);
    const updatedAt = stamp(note.updatedAt);
    const membershipAt = Object.hasOwn(note, "membershipAt") ? stamp(note.membershipAt) : undefined;
    if (!index && membershipAt !== undefined && membershipAt > updatedAt)
      throw new Error("Invalid filing revision");
    if (unfiled && note.folderId !== null) throw new Error("Invalid automatic note move");
    if (encoded && note.encoding !== "parts-v1") throw new Error("Invalid note encoding");
    if (typeof note.favorite !== "boolean" || !Array.isArray(note.history) || note.history.length > 100) {
      throw new Error("Invalid vault note");
    }
    versionCount += note.history.length;
    if (versionCount > MAX_VERSIONS) throw new Error("Too many note versions");
    const history = note.history.map((value): VaultVersion => {
      const version = object(value, ["at", "markdown"]);
      return { at: stamp(version.at), markdown: count(string(version.markdown, MAX_TEXT)) };
    });
    return {
      id: count(id(note.id)), title: count(string(note.title, 4096)), markdown: count(string(note.markdown, MAX_TEXT)),
      folderId: nullableId(note.folderId), favorite: note.favorite,
      ...(membershipAt !== undefined && { membershipAt: Math.min(updatedAt, membershipAt) }),
      updatedAt: Math.max(updatedAt, ...history.map((version) => version.at)), history,
      ...(encoded ? { encoding: "parts-v1" as const } : {}),
      ...(unfiled && { unfiledByFolderDeletion: id(note.unfiledByFolderDeletion) }),
    };
  });
  const folders: VaultFolder[] = root.folders.map((value): VaultFolder => {
    const extra = legacy ? [] : index ? ["createdAt", "cfg", "hint", "hintAt", "hintVerified", "contentAt"] : ["createdAt"];
    const located = !legacy && (scoped || (value != null && Object.hasOwn(value, "roomId")));
    const folder = object(value, ["id", "name", "parentId", "updatedAt", ...(legacy ? [] : located ? ["roomId", "shared"] : ["shared"]),
      ...extra.filter(key => value != null && Object.hasOwn(value, key))]);
    if (!legacy && ((located && !validRoom(folder.roomId)) ||
        typeof folder.shared !== "boolean")) throw new Error("Invalid folder room");
    let config = Object.hasOwn(folder, "cfg") ? scopeConfig(folder.cfg, folder.roomId as string) : undefined;
    if (Object.hasOwn(folder, "hint")) {
      const hint = inviteHint(folder.hint, folder.roomId as string, stamp(folder.hintAt ?? 0), folder.hintVerified === true);
      if (!hint) throw new Error("Invalid folder provider hint");
      config ??= hint;
    }
    return { id: count(id(folder.id)), name: count(string(folder.name, 4096)),
      parentId: nullableId(folder.parentId),
      ...(!legacy && { shared: folder.shared as boolean }), ...(located && { roomId: folder.roomId as string }),
      updatedAt: stamp(folder.updatedAt),
      ...(Object.hasOwn(folder, "createdAt") && { createdAt: stamp(folder.createdAt) }),
      ...indexConfig(config),
      ...(Object.hasOwn(folder, "contentAt") && { contentAt: stamp(folder.contentAt) }) };
  });
  for (const records of [notes, folders]) {
    if (new Set(records.map((record) => record.id)).size !== records.length) throw new Error("Duplicate vault id");
    records.sort((a, b) => compare(a.id, b.id));
  }
  const tombstones = parseTombstones(root.tombstones, stamp);
  const result: VaultState = { schema, notes, folders, tombstones };
  if (scoped) {
    const rootId = id(root.rootId);
    if (typeof root.provisional !== "boolean" || notes.some(note => note.folderId !== rootId) ||
        folders.some(folder => folder.id === rootId ? folder.parentId === rootId : folder.parentId !== rootId)) {
      throw new Error("Record outside folder vault");
    }
    const moves = parseMoves(root.moves, rootId, tombstones.notes);
    Object.assign(result, { rootId, moves, provisional: root.provisional });
  } else if (!legacy) {
    if (Object.hasOwn(root, "rotations")) {
      const edges = mergeRotations([], parseRotations(root.rotations, ceiling));
      rotationTargets(edges);
      if (edges.length) result.rotations = edges;
    }
    const recovery = root.migrationFolders ?? [];
    if (!Array.isArray(recovery) || recovery.length > MAX_RECORDS) throw new Error("Invalid migration folders");
    const migrating = new Set(recovery.map(id));
    if (folders.some(f => !f.roomId && (!migrating.has(f.id) || f.cfg || f.hint))) throw new Error("Missing folder location");
    if (notes.some(note => note.folderId !== null && !migrating.has(note.folderId))) throw new Error("Filed note in vault index");
    if (migrating.size) result.migrationFolders = [...migrating].sort(compare);
    const settings = root.settings === null ? null : object(root.settings, ["theme", "language", "updatedAt"]);
    if (settings && !isAppSettings(settings)) throw new Error("Invalid app settings");
    result.settings = settings && { theme: settings.theme as AppSettingsRevision["theme"],
      language: settings.language as AppSettingsRevision["language"], updatedAt: stamp(settings.updatedAt) };
  }
  if (scoped && new Set(folders.map(folder => folder.roomId)).size !== folders.length) throw new Error("Duplicate folder room");
  listParts(result);
  const json = JSON.stringify(result);
  if (json.length > MAX_TOTAL) throw new Error("Vault state is too large");
  let bytes = 0;
  for (let i = 0; i < json.length; i++) {
    const char = json.charCodeAt(i);
    if (char < 0x80) bytes++;
    else if (char < 0x800) bytes += 2;
    else if (char >= 0xd800 && char <= 0xdbff && i + 1 < json.length &&
             json.charCodeAt(i + 1) >= 0xdc00 && json.charCodeAt(i + 1) <= 0xdfff) { bytes += 4; i++; }
    else bytes += 3;
    if (bytes > MAX_TOTAL) throw new Error("Vault state is too large");
  }
  return result;
}

export function mergeStates(local: VaultState, remote: VaultState): VaultState {
  if (local.schema === INDEX_SCHEMA && remote.schema === INDEX_SCHEMA) return mergeIndex(local, remote);
  if (local === remote || JSON.stringify(local) === JSON.stringify(remote)) return local;
  if (local.schema === SCOPE_SCHEMA) {
    const authoritative = local.provisional !== remote.provisional ? (local.provisional ? remote : local)
      : local.rootId! <= remote.rootId! ? local : remote;
    const rootId = authoritative.rootId!;
    local = rebaseScope(local, rootId);
    remote = rebaseScope(remote, rootId);
    // The temporary join name and revision cannot outrank the real folder.
    if (local.provisional && !remote.provisional) local.folders = local.folders.filter(folder => folder.id !== rootId);
    if (remote.provisional && !local.provisional) remote.folders = remote.folders.filter(folder => folder.id !== rootId);
    const children = [...local.folders, ...remote.folders].filter(f => f.id !== rootId);
    const { canonical } = folderAliases(children);
    const ids = new Map<string, string>();
    const reserved = new Set(children.map(f => f.id));
    const claimed = new Set([rootId]);
    for (const [room, identity] of [...canonical].sort(([a], [b]) => compare(a, b))) {
      const id = claimed.has(identity.id) ? suffixedFolderId(identity.id, room, reserved) : identity.id;
      ids.set(room, id);
      claimed.add(id);
      reserved.add(id);
    }
    local = rebaseScopeChildren(local, ids);
    remote = rebaseScopeChildren(remote, ids);
  }
  const notes = mergeRecords(local.notes, remote.notes, local.tombstones.notes, remote.tombstones.notes);
  const folders = mergeFolders(local.folders, remote.folders, local.tombstones.folders, remote.tombstones.folders,
    latestNoteEdits(notes.records), local.schema === SCOPE_SCHEMA ? local.rootId : undefined);
  const tombstones = { notes: notes.deleted, folders: folders.deleted };
  if (local.schema === SCOPE_SCHEMA) {
    const moves = Object.fromEntries(Object.entries(notes.deleted).flatMap(([id, at]) => {
      const target = [local, remote].filter(state => state.tombstones.notes[id] === at)
        .map(state => state.moves?.[id] ?? "").sort().at(-1);
      return target ? [[id, target]] : [];
    }));
    return parseState({ schema: SCOPE_SCHEMA, rootId: local.rootId, notes: notes.records, folders: folders.records,
      tombstones, moves, provisional: local.provisional && remote.provisional });
  }
  if (local.schema === LEGACY_SCHEMA || remote.schema === LEGACY_SCHEMA) {
    return parseState({ schema: LEGACY_SCHEMA, notes: notes.records.map(({ unfiledByFolderDeletion: _from, ...note }) => note),
      folders: folders.records.map(({ id, name, parentId, updatedAt }) => ({ id, name, parentId, updatedAt })), tombstones });
  }
  throw new Error("Incompatible vault checkpoints");
}

function mergeFolders(left: VaultFolder[], right: VaultFolder[], leftDeleted: Tombstones["folders"],
  rightDeleted: Tombstones["folders"], edits: ReadonlyMap<string, number>, rootId?: string) {
  const keepDeletion = (deleted: Tombstones["folders"]) => Object.fromEntries(Object.entries(deleted).filter(([id, at]) =>
    (rootId !== undefined && id !== rootId) || !folderSurvivesDeletion(0, edits.get(id) ?? 0, at)));
  return mergeRecords(left, right, keepDeletion(leftDeleted), keepDeletion(rightDeleted));
}

function mergeIndex(local: VaultState, remote: VaultState): VaultState {
  const rotations = mergeRotations(local.rotations ?? [], remote.rotations ?? []);
  const redirects = rotationTargets(rotations);
  const located = new Map([...local.folders, ...remote.folders].filter(f => f.roomId)
    .sort((a, b) => compare(a.roomId!, b.roomId!)).map(f => [f.id, f.roomId!]));
  const inputs = [local, remote].map(state => ({
    state, rooms: new Map(state.folders.map(f => [f.id, redirects.get(f.roomId!) ?? f.roomId ?? located.get(f.id) ?? ":" + f.id])),
  }));

  // Folder IDs are local to each input. Group by room before assigning IDs or
  // interpreting a note, child, or tombstone's reference to a folder.
  const identities = new Map<string, { folders: VaultFolder[]; activity: number; contentAt?: number; setting?: IndexSetting }>();
  for (const { state, rooms } of inputs) {
    const edits = latestNoteEdits(state.notes);
    const children = new Map<string, number>();
    for (const f of state.folders) if (f.parentId) children.set(f.parentId, Math.max(children.get(f.parentId) ?? 0, f.updatedAt));
    for (const f of state.folders) {
      const room = rooms.get(f.id)!;
      const info = identities.get(room) ?? { folders: [], activity: 0 };
      const at = edits.get(f.id) ?? f.contentAt;
      if (at !== undefined) info.contentAt = Math.max(info.contentAt ?? 0, at, f.contentAt ?? 0);
      info.activity = Math.max(info.activity, info.contentAt ?? 0, children.get(f.id) ?? 0);
      const setting = f.cfg ?? inviteHint(f.hint, room, f.hintAt, f.hintVerified);
      if (f.roomId === room && setting && newerConfig(setting, info.setting)) info.setting = setting;
      info.folders.push(f);
      identities.set(room, info);
    }
  }
  const ordered = [...identities].map(([room, info]) => {
    const created = new Map<string, number>();
    for (const f of info.folders) if (f.createdAt !== undefined) created.set(f.id, Math.min(created.get(f.id) ?? Infinity, f.createdAt));
    const candidates = info.folders.map(f => ({ id: f.id, createdAt: created.get(f.id) })).sort(compareFolderIdentity);
    return { room, info, identity: candidates[0], updatedAt: Math.max(...info.folders.map(f => f.updatedAt)) };
  }).sort((a, b) => b.info.activity - a.info.activity || b.updatedAt - a.updatedAt || compare(a.room, b.room));
  const reserved = new Set(ordered.map(item => item.identity.id));
  const claimed = new Set<string>();
  const ids = new Map<string, string>();
  const folders: VaultFolder[] = [];
  for (const { room, info, identity } of ordered) {
    let key = identity.id;
    if (claimed.has(key)) {
      // Older compact indexes did not distinguish an empty room from an
      // unrestored checkpoint. Retain the room whenever its contents are unknown.
      if (info.contentAt === 0 && !info.activity) continue;
      key = suffixedFolderId(key, room, reserved);
      reserved.add(key);
    }
    claimed.add(key);
    ids.set(room, key);
  }
  const notes: VaultNote[][] = [];
  const deletions: Tombstones["folders"][] = [];
  const migrating = new Set<string>();
  const content = new Map<string, number>();
  const knownRooms = new Set([...local.folders, ...remote.folders].map(f => f.roomId));
  for (const { state, rooms } of inputs) {
    const mapId = (id: string) => ids.get(rooms.get(id)!) ?? id;
    notes.push(state.notes.map(n => ({ ...n, folderId: n.folderId && mapId(n.folderId),
      ...(n.unfiledByFolderDeletion && { unfiledByFolderDeletion: mapId(n.unfiledByFolderDeletion) }) })));
    for (const id of state.migrationFolders ?? []) migrating.add(mapId(id));
    const deleted = emptyTombstones().folders;
    for (const [id, at] of Object.entries(state.tombstones.folders)) deleted[mapId(id)] = Math.max(at, deleted[mapId(id)] ?? 0);
    deletions.push(deleted);
    for (const { cfg: _cfg, hint: _hint, hintAt: _hintAt, hintVerified: _verified, contentAt: _content, ...f } of state.folders) {
      const room = rooms.get(f.id)!;
      const id = ids.get(room);
      if (!id) continue;
      const replacement = redirects.get(f.roomId!);
      if (replacement && knownRooms.has(replacement)) continue;
      const detached = !!replacement;
      const parentId = detached ? null : f.parentId && mapId(f.parentId);
      folders.push({ ...f, id, roomId: room, parentId: parentId === id ? null : parentId, shared: detached ? false : f.shared });
    }
  }
  const createdAt = new Map(ordered.map(item => [item.room, item.identity.createdAt]));
  for (const [room, id] of ids) content.set(id, identities.get(room)!.contentAt ?? 0);
  const merged = mergeFolders(folders, [], deletions[0], deletions[1], content);
  const mergedNotes = mergeRecords(notes[0], notes[1],
    local.tombstones.notes, remote.tombstones.notes);
  return parseState({ schema: INDEX_SCHEMA, notes: mergedNotes.records,
    folders: merged.records.map(({ createdAt: _created, ...f }) => {
      const { setting, contentAt } = identities.get(f.roomId!)!;
      const created = createdAt.get(f.roomId!);
      const { roomId, ...meta } = f;
      return { ...meta, ...(!roomId!.startsWith(":") && { roomId }), ...(created !== undefined && { createdAt: created }), ...indexConfig(setting), ...(contentAt !== undefined && { contentAt }) };
    }),
    migrationFolders: [...migrating],
    tombstones: { notes: mergedNotes.deleted, folders: merged.deleted },
    settings: mergeSettings(local.settings ?? null, remote.settings ?? null),
    ...(rotations.length && { rotations }),
  });
}

export function mergeSettings(local: AppSettingsRevision | null, remote: AppSettingsRevision | null) {
  const wrap = (settings: AppSettingsRevision | null) => settings ? [{ ...settings, id: "settings" }] : [];
  const winner = mergeRecords(wrap(local), wrap(remote), {}, {}).records[0];
  return winner ? { theme: winner.theme, language: winner.language, updatedAt: winner.updatedAt } : null;
}

export function rebaseScopeChildren(state: VaultState, ids: ReadonlyMap<string, string>): VaultState {
  const aliases = new Map<string, string>();
  const folders = state.folders.map(f => {
    const id = ids.get(f.roomId!);
    if (f.id === state.rootId || !id || id === f.id) return f;
    aliases.set(f.id, id);
    return { ...f, id };
  });
  if (!aliases.size) return state;
  const deleted = emptyTombstones().folders;
  for (const [id, at] of Object.entries(state.tombstones.folders)) {
    const key = aliases.get(id) ?? id;
    deleted[key] = Math.max(at, deleted[key] ?? 0);
  }
  return { ...state, folders, tombstones: { ...state.tombstones, folders: deleted },
    moves: Object.fromEntries(Object.entries(state.moves ?? {}).map(([id, to]) => [id, aliases.get(to) ?? to])) };
}

export function rebaseScope(state: VaultState, rootId: string): VaultState {
  if (state.rootId === rootId) return { ...state };
  const from = state.rootId!;
  const folders = state.folders.filter(folder => folder.id === from || folder.id !== rootId)
    .map(folder => ({ ...folder, id: folder.id === from ? rootId : folder.id,
      parentId: folder.parentId === from ? rootId : folder.parentId }));
  const { [from]: deletedRoot, ...deleted } = state.tombstones.folders;
  if (deletedRoot !== undefined) deleted[rootId] = deletedRoot;
  return { ...state, rootId, folders, notes: state.notes.map(note => ({ ...note, folderId: rootId })),
    tombstones: { ...state.tombstones, folders: deleted },
    moves: Object.fromEntries(Object.entries(state.moves ?? {}).filter(([, to]) => to !== rootId)) };
}
