import {
  createScopeVaultManager, defaultScopeConfig, deriveEscrowKeys, EscrowClient, headHash, loadAppState,
  type ManagedScope, type ScopeConfig, type ScopeVault, type ScopeVaultManagerOptions,
} from "@tik-choco/mistvault";
import { folderEntries, syncFolders, validRoom } from "../folderRecords";
import { folderSync, type FolderSync } from "../folderSync";
import { notifyNoteChange, subscribeNoteChanges } from "../noteChanges";
import { createFolderVaultAdapter, type VaultState } from "./adapter";
import { DELETIONS_KEY, deletedScopes, folderPendingKey, scopeStateKey, folderRestoreChecks, folderRestorePending, indexPartsPending, migratingFolders, retiredFolders } from "./folderLifecycle";
import { nextTimestamp, readTombstones } from "./metadata";
import { CONFIGS_KEY, inviteHint, newerConfig, pendingRotations,
  publicationRooms, readRotations, readScopeConfigs, rotationTargets } from "./indexMetadata";
import { acknowledgeCheckpoint, importCheckpointLocations, indexReceipts, retainedNotes } from "./transfers";

const APP = "tc-note";
type Realtime = Pick<FolderSync, "isWriter" | "setVaultCfgHandler" | "broadcastVaultCfg">;

type Setting = Pick<ScopeConfig, "mode" | "room">;
interface FolderScope {
  id: string;
  adapter: ReturnType<typeof createFolderVaultAdapter>;
  initial: Setting | Promise<Setting>;
  hint?: Setting;
  usedDefault?: boolean;
  revision?: string;
  readHead?: boolean;
  vault?: ScopeVault;
  detach?: () => void;
}

function sameSetting(a?: Setting, b?: Setting) {
  return a?.mode === b?.mode && a?.room === b?.room;
}

// mistvault reads an existing scope state before defaultConfig. Preserve the
// checkpoint watermark when demoting an older hint, reset it when switching providers.
function prepareHint(storage: Storage, room: string, hint?: Setting) {
  const key = scopeStateKey(room);
  const raw = storage.getItem(key);
  if (!raw) return;
  let saved;
  try { saved = JSON.parse(raw); } catch { return; }
  const cfg = saved?.cfg;
  if (!cfg || cfg.rev !== 0) return;
  if (hint && !sameSetting(hint, cfg)) storage.removeItem(key);
  else if (cfg.by) storage.setItem(key, JSON.stringify({ ...saved, cfg: { ...cfg, by: "" }, sharedConfig: false }));
}

export function createNoteScopeVaults(options: Omit<ScopeVaultManagerOptions, "app">, realtime: Realtime = folderSync) {
  const manager = createScopeVaultManager<VaultState>({ ...options, app: APP });
  const storage = options.storage ?? localStorage;
  const entries = new Map<string, FolderScope>();
  const roomByFolder = new Map<string, string>();
  type SavedHead = Pick<ReturnType<ScopeVault["getView"]>, "room" | "lastSeq" | "savedAt" | "restoredAt">;
  interface Retirement { room: string; head: SavedHead; indexSlot?: string }
  const retirementKey = "tc-note:vault-retiring-heads-v1";
  const retirements = (): Retirement[] => JSON.parse(storage.getItem(retirementKey) ?? "[]");

  function remember(room: string, cfg: ScopeConfig) {
    if (!cfg.by || cfg.rev === 0) return;
    const configs = readScopeConfigs(storage);
    if (!newerConfig(cfg, configs.get(room))) return;
    configs.set(room, cfg);
    storage.setItem(CONFIGS_KEY, JSON.stringify([...configs].sort(([a], [b]) => a < b ? -1 : 1)));
    queueMicrotask(() => notifyNoteChange("local"));
  }

  function bind(room: string, entry: FolderScope, scope: ScopeVault) {
    let receiving = false;
    const offConfig = scope.onConfig(cfg => {
      if (cfg.rev === 0 || !cfg.by) return;
      remember(room, cfg);
      if (!receiving) realtime.broadcastVaultCfg(room, cfg);
    });
    const offRealtime = realtime.setVaultCfgHandler(room, {
      receive: (cfg, from) => {
        if ((cfg as Partial<ScopeConfig> | null)?.rev === 0) return false;
        // FolderSync re-announces accepted wire updates.
        receiving = true;
        try { return scope.receiveConfig(cfg, from); }
        finally { receiving = false; }
      },
      current: () => {
        const cfg = scope.getView().config;
        return cfg.by && cfg.rev > 0 ? cfg : null;
      },
    });
    // Only an ACK for the same local revision can release a recovery copy.
    // A restore also advances lastSeq, and an older save can finish after an edit.
    let savingRevision: string | undefined;
    const offSave = scope.subscribe(view => {
      if (view.status === "searching") entry.readHead = false;
      if (view.status === "upToDate" || view.status === "restored") entry.readHead = true;
      if (view.status === "restored" && view.lastSeq > 0 && !view.config.by && sameSetting(entry.hint, view.config)) {
        const configs = readScopeConfigs(storage);
        const hint = configs.get(room);
        if (hint && !hint.rev && !hint.hintVerified && sameSetting(hint, view.config)) {
          configs.set(room, { ...hint, hintVerified: true });
          storage.setItem(CONFIGS_KEY, JSON.stringify([...configs]));
          queueMicrotask(() => notifyNoteChange("local"));
        }
      }
      if (view.status === "saving") { savingRevision ??= entry.revision; return; }
      const revision = savingRevision;
      savingRevision = undefined;
      if (!view.room || !view.lastSeq || view.parts.omitted || entry.adapter.hasPendingNotes() || indexPartsPending(entry.id, storage)) return;
      const restored = view.status === "restored";
      if (!restored && (view.status !== "saved" || !revision || revision !== entry.revision)) return;
      const saved = JSON.parse(storage.getItem(scopeStateKey(room)) ?? "null");
      if (saved?.lastSeq !== view.lastSeq || saved.scope?.split("\n")[1] !== view.room || (!restored && saved.dirty)) return;
      const receipt = entry.adapter.checkpoint(restored);
      if (!receipt) return;
      const { checkpoint, afterRestore } = receipt;
      const setting = readScopeConfigs(storage).get(room);
      const cfg = sameSetting(setting, view.config) ? setting! : view.config;
      const changed = acknowledgeCheckpoint(room, checkpoint, storage, cfg, afterRestore);
      if (restored) {
        if (changed) queueMicrotask(() => notifyNoteChange("local"));
        return;
      }
      const queued = deletedScopes(storage);
      if (queued.some(item => item.roomId === room && checkpoint.tombstones.folders[item.id] >= item.at && !checkpoint.folders.length)) {
        storage.setItem(DELETIONS_KEY, JSON.stringify(queued.filter(item => item.roomId !== room)));
        reconcile(false);
        return;
      }
      if (changed) notifyNoteChange("local");
    });
    return () => { offConfig(); offRealtime(); offSave(); };
  }

  function reconcile(markNew: boolean) {
    const revoked = new Set(readRotations(storage).map(rotation => rotation.oldRoomId));
    const live = new Map(syncFolders().filter(folder => validRoom(folder.roomId) && !revoked.has(folder.roomId))
      .map(folder => [folder.roomId!, folder]));
    const pending = pendingRotations(storage);
    const configs = readScopeConfigs(storage);
    const sources = publicationRooms(pending);
    const queued = deletedScopes(storage);
    // Undo cancels an unsent deletion. Its newer root revision will also beat a tombstone already sent.
    const queuedByRoom = new Map(queued.filter(item => !live.has(item.roomId) && !revoked.has(item.roomId)).map(item => [item.roomId, item]));
    if (queuedByRoom.size !== queued.length) storage.setItem(DELETIONS_KEY, JSON.stringify([...queuedByRoom.values()]));
    const retired = new Map(queuedByRoom);
    const activeIds = new Set([...live.values()].map(folder => folder.id));
    for (const [room, { folder, at }] of retiredFolders(storage)) {
      if (!live.has(room) && !activeIds.has(folder.id) && !revoked.has(room) && !retired.has(room)) {
        retired.set(room, { id: folder.id, roomId: room, at });
      }
    }
    const wanted = new Set([...live.keys(), ...retired.keys()]);
    const inherited = new Map<string, Setting | Promise<Setting>>();
    for (const [room, folder] of live) {
      const oldRoom = roomByFolder.get(folder.id);
      if (!oldRoom || !sources.has(room) || oldRoom === room || !folder.authorVaultDefault || folder.awaitingRoot) {
        const source = sources.get(room);
        if (source && configs.has(source)) inherited.set(room, configs.get(source)!);
        continue;
      }
      const old = manager.get(oldRoom)?.getView();
      const entry = entries.get(oldRoom);
      if (old && entry) {
        const resolving = entry.usedDefault && !old.config.by && !old.room && old.mode === "auto";
        inherited.set(room, resolving ? entry.initial : old.config);
      }
    }
    for (const [room, entry] of entries) {
      const cfg = configs.get(room);
      const changedHint = cfg?.rev === 0 && !sameSetting(entry.hint, cfg) && !manager.get(room)?.getView().config.rev;
      if (wanted.has(room) && !changedHint) continue;
      const at = readTombstones().folders[entry.id];
      // Freeze the final snapshot for a remote deletion whose apply is still finishing.
      if (at !== undefined) entry.adapter.setDeletion({ roomId: room, id: entry.id, at });
      entry.detach?.();
      entries.delete(room);
    }
    roomByFolder.clear();
    for (const [room, folder] of live) roomByFolder.set(folder.id, room);
    const managed: ManagedScope<VaultState>[] = [...wanted].map(roomId => {
      const id = live.get(roomId)?.id ?? retired.get(roomId)!.id;
      let entry = entries.get(roomId);
      if (!entry) {
        const cfg = configs.get(roomId);
        const hint = cfg?.rev === 0 ? cfg : undefined;
        prepareHint(storage, roomId, hint);
        // Reconcile tracks revisions per folder. Global note changes also include unrelated scopes.
        const adapter = { ...createFolderVaultAdapter(roomId), subscribe: () => () => {} };
        entry = { id, adapter, hint,
          initial: cfg ?? inherited.get(roomId) ?? defaultScopeConfig(storage) };
        entries.set(roomId, entry);
      }
      entry.id = id;
      entry.adapter.setDeletion(retired.get(roomId));
      return { roomId, adapter: entry.adapter, isWriter: () => entries.get(roomId) === entry && realtime.isWriter(roomId) && entry.adapter.canSave(entry.id) &&
        (roomByFolder.get(entry.id) === roomId || deletedScopes(storage).some(item => item.roomId === roomId)), defaultConfig: () => {
        entry.usedDefault = true;
        return entry.initial;
      } };
    });
    manager.sync(managed);
    const migrating = migratingFolders();
    const retained = retainedNotes(storage);
    for (const room of wanted) {
      const folder = live.get(room);
      const deletion = retired.get(room);
      const scope = manager.get(room)!;
      const entry = entries.get(room)!;
      const config = configs.get(room);
      if (!entry.detach) {
        entry.vault = { ...scope, configure: (mode, provider) =>
          !folderRestorePending(room, storage) && scope.configure(mode, provider) };
        entry.detach = bind(room, entry, scope);
        const setting = inherited.get(room);
        if (config?.by && config.rev > 0) {
          scope.receiveConfig(config, config.by);
        } else if (setting) {
          const carry = (cfg: Setting) => scope.configure(cfg.mode, cfg.room);
          if ("mode" in setting) carry(setting);
          else void setting.then(carry);
        } else if (folder?.authorVaultDefault && !entry.hint) {
          void scope.materializeDefault();
        }
        remember(room, scope.getView().config);
      } else if (config?.by && config.rev > 0) {
        scope.receiveConfig(config, config.by);
      }
      const recovering = migrating.has(entry.id) || sources.has(room);
      const pinned = retained.filter(item => item.source === room).map(item => [item.note.id, item.note.updatedAt]);
      const revision = folder ? JSON.stringify([scope.getView().config, pinned, recovering, recovering && indexPartsPending(entry.id, storage),
        folderEntries(folder).map(({ key, fingerprint }) => [key, fingerprint]).sort()]) : JSON.stringify([deletion, pinned]);
      const previous = entry.revision;
      if (previous !== revision) {
        entry.revision = revision;
        if (previous !== undefined || markNew || deletion || recovering) scope.changed();
        if (queuedByRoom.has(room) || (previous === undefined && sources.has(room))) void scope.saveNow();
      }
      if (entry.adapter.readyToRetryMoves()) void scope.restoreNow();
    }
  }

  return {
    get(room: string) {
      const entry = entries.get(room);
      return entry && (roomByFolder.get(entry.id) === room || deletedScopes(storage).some(item => item.roomId === room))
        ? entry.vault : undefined;
    },
    rooms: manager.rooms,
    subscribe: manager.subscribe,
    hint(room: string, param: unknown) {
      const hint = inviteHint(param, room);
      if (!validRoom(room) || readRotations(storage).some(edge => edge.oldRoomId === room) || !hint || manager.get(room)?.getView().config.rev) return;
      const configs = readScopeConfigs(storage);
      const previous = configs.get(room);
      if (previous?.rev || (previous?.hintVerified && !sameSetting(previous, hint))) return;
      configs.set(room, { ...hint, hintAt: nextTimestamp(previous?.hintAt ?? 0), ...(previous?.hintVerified && { hintVerified: true }) });
      storage.setItem(CONFIGS_KEY, JSON.stringify([...configs]));
      notifyNoteChange("local");
    },
    start() {
      const rooms = syncFolders().flatMap(f => f.roomId ? [f.roomId] : []);
      importCheckpointLocations([...rooms, ...pendingRotations(storage).map(edge => edge.oldRoomId)], storage);
      const waiting = (room: string) => {
        const entry = entries.get(room);
        const view = manager.get(room)?.getView();
        return view?.config.mode !== "off" && (!entry?.readHead || entry.adapter.hasPendingNotes() || indexPartsPending(entry.id, storage));
      };
      indexReceipts.set(storage, checkpoint => {
        const redirects = rotationTargets(checkpoint.rotations ?? []);
        const published = new Set(checkpoint.folders.map(f => f.roomId));
        const indexSlot = loadAppState(APP, storage).scope;
        const pending = retirements();
        const ready = pending.filter(item => (!item.indexSlot || item.indexSlot === indexSlot) &&
          redirects.has(item.room) && !published.has(item.room) && published.has(redirects.get(item.room)!));
        if (!ready.length) return;
        storage.setItem(retirementKey, JSON.stringify(pending.filter(item => !ready.includes(item))));
        for (const item of ready) void deleteSavedHead(options, item.room, item.head);
      });
      folderRestoreChecks.set(storage, waiting);
      const detach = subscribeNoteChanges(() => reconcile(true));
      reconcile(false);
      return () => {
        detach();
        if (folderRestoreChecks.get(storage) === waiting) folderRestoreChecks.delete(storage);
        indexReceipts.delete(storage);
        for (const entry of entries.values()) entry.detach?.();
        manager.dispose();
      };
    },
    prepareDeleteOldHead(room: string): (() => Promise<void>) | undefined {
      const view = manager.get(room)?.getView();
      const id = entries.get(room)?.id;
      if (!id || !view?.room || !view.lastSeq || view.savedAt <= view.restoredAt || !realtime.isWriter(room)) return;
      const indexSlot = loadAppState(APP, storage).scope;
      return async () => {
        const replacement = roomByFolder.get(id);
        if (!replacement || replacement === room) return;
        const entry = entries.get(replacement);
        const scope = manager.get(replacement);
        if (!entry || !scope) return;
        const { lastSeq, savedAt, restoredAt } = view;
        const head = { room: view.room, lastSeq, savedAt, restoredAt };
        storage.setItem(retirementKey, JSON.stringify([...retirements().filter(item => item.room !== room),
          { room, head, indexSlot }]));
        scope.changed();
        await scope.saveNow();
      };
    },
  };
}

async function deleteSavedHead(options: Pick<ScopeVaultManagerOptions, "transportFor" | "storage">, room: string,
  view: Pick<ReturnType<ScopeVault["getView"]>, "room" | "lastSeq" | "savedAt" | "restoredAt">): Promise<void> {
  let client: EscrowClient | undefined;
  try {
    const storage = options.storage ?? localStorage;
    if (storage.getItem(await folderPendingKey(room))) return;
    const raw = storage.getItem(scopeStateKey(room));
    const saved = JSON.parse(raw ?? "null");
    if (saved?.lastSeq !== view.lastSeq || saved.savedAt !== view.savedAt || saved.restoredAt !== view.restoredAt || !saved.lastHash) return;
    client = new EscrowClient(options.transportFor(view.room), view.room);
    if (typeof client.deleteSlot !== "function" || !await client.waitForProvider(2000)) return;
    const keys = await deriveEscrowKeys(APP, room);
    const head = await client.getHead(keys.slot, 2000);
    if (head?.seq === view.lastSeq && head.writer === keys.writer && await headHash(head) === saved.lastHash &&
        [...client.providers.values()].some(provider => provider.features?.includes("delete"))) {
      await client.deleteSlot(APP, room, head);
    }
  } catch {
    // Rotation already revoked the invite locally. Deleting the old head is best effort.
  } finally {
    client?.dispose();
  }
}
