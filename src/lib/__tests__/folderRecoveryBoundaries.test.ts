import { createVault, deriveEscrowKeys, EscrowClient, saveSettings, scopeInviteParam, sha256, utf8 } from "@tik-choco/mistvault";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryProvider, memoryStorage } from "@tik-choco/mistvault/testing";
import type { VaultCfgHandler } from "../folderSync";
import { createFolder, joinFolder, loadNote, saveNote, setFolderRoom, setNoteFolder } from "../mistlib";
import { createVaultAdapter } from "../vault/adapter";
import { CONFIGS_KEY } from "../vault/indexMetadata";
import { createNoteScopeVaults } from "../vault/scopes";

const blobs = vi.hoisted(() => new Map<string, Uint8Array>());
vi.mock("@tik-choco/mistlib-web", () => ({
  storage_add: async (_name: string, bytes: Uint8Array) => {
    const cid = `local-${blobs.size}`;
    blobs.set(cid, bytes.slice());
    return cid;
  },
  storage_get: async (cid: string) => blobs.get(cid)!,
}));
vi.mock("../mistNode", () => ({ ensureMistNode: async () => {}, currentNodeId: () => "self", createSharedMistNode: vi.fn() }));

const stops = new Set<() => void>();
afterEach(() => {
  for (const stop of stops) stop();
  vi.unstubAllGlobals();
});

function devices() {
  const personal = new MemoryProvider();
  const folderProvider = new MemoryProvider();
  function open(nodeId: string, personalAccess = true, storage = memoryStorage()) {
    vi.stubGlobal("localStorage", storage);
    if (personalAccess) saveSettings({ v: 1, code: "tcv1-aaaaaaaaaaaaaaaaaaaaaaaaaa", mode: "custom", room: "personal", rev: 1 }, storage);
    const handlers = new Map<string, VaultCfgHandler>();
    const broadcast = vi.fn();
    let active = true;
    const scopes = createNoteScopeVaults({ nodeId, storage,
      transportFor: room => room === "personal" ? personal : folderProvider }, {
      isWriter: () => active, broadcastVaultCfg: broadcast,
      setVaultCfgHandler(room, handler) {
        handlers.set(room, handler);
        return () => { handlers.delete(room); };
      },
    });
    const stopScopes = scopes.start();
    const index = createVault({ adapter: createVaultAdapter(), storage, transport: personal });
    const stop = () => { active = false; index.dispose(); stopScopes(); stops.delete(stop); };
    stops.add(stop);
    return { index, scopes, handlers, broadcast, stop, storage };
  }
  return { open, folderProvider };
}

async function fileNote(id: string, folderId: string, markdown: string) {
  await saveNote(id, id, markdown);
  setNoteFolder(id, folderId);
}

it("restores the current invite when another guest holds an older Off invite", async () => {
  const { open } = devices();
  const owner = open("owner");
  const folder = createFolder("Team");
  const room = folder.roomId!;
  setFolderRoom(folder.id, room);
  const scope = owner.scopes.get(room)!;
  await scope.restoreNow();
  scope.configure("off");
  const staleInvite = scopeInviteParam(scope.getView().config);
  scope.configure("custom", "team-provider");
  const currentInvite = scopeInviteParam(scope.getView().config);
  await fileNote("team-note", folder.id, "Owner's checkpoint");
  await scope.saveNow();
  expect(scope.getView().lastSeq).toBe(1);
  owner.stop();

  const stale = open("z-guest", false);
  stale.scopes.hint(room, staleInvite);
  joinFolder(room, "Team");
  const helloConfig = stale.handlers.get(room)!.current();
  stale.stop();
  const current = open("a-guest", false);
  current.scopes.hint(room, currentInvite);
  joinFolder(room, "Team");
  const receiver = current.handlers.get(room)!;
  if (helloConfig) receiver.receive(helloConfig, "z-guest");
  // An older guest can send its invite hint as a revision-zero frame.
  receiver.receive({ mode: "off", room: "", rev: 0, by: "z-guest" }, "z-guest");
  await current.scopes.get(room)!.restoreNow();
  expect(await loadNote("team-note")).toBe("Owner's checkpoint");
  expect(helloConfig).toBeNull();
  expect(stale.broadcast).not.toHaveBeenCalled();
  expect(receiver.current()).toBeNull();
  const authored = { mode: "off", room: "", rev: 1, by: "owner" };
  expect(receiver.receive(authored, "owner")).toBe(true);
  expect(receiver.current()).toEqual(authored);
});

it("demotes legacy invite settings on disk and in the index, and lets a later invite update a live unauthored scope", async () => {
  const { open } = devices();
  const room = "shared-room";
  const storage = memoryStorage();
  vi.stubGlobal("localStorage", storage);
  joinFolder(room, "Team");
  const legacy = { mode: "off", room: "", rev: 0, by: "old-guest" } as const;
  storage.setItem(CONFIGS_KEY, JSON.stringify([[room, legacy]]));
  const key = `tc-vault:scope:tc-note:${(await sha256(utf8(`tc-note\n${room}`))).slice(0, 32)}:v1`;
  storage.setItem(key, JSON.stringify({ cfg: legacy, sharedConfig: true }));
  const guest = open("guest", false, storage);
  expect(guest.scopes.get(room)!.getView().config).toEqual({ ...legacy, by: "" });
  expect(guest.handlers.get(room)!.current()).toBeNull();

  const adapter = createVaultAdapter();
  const oldIndex = await adapter.snapshot();
  expect(oldIndex.folders).toEqual([]);
  const folder = joinFolder(room, "Team");
  oldIndex.folders.push({ id: folder.id, name: folder.name, parentId: null, updatedAt: 0, roomId: room, shared: true, cfg: legacy });
  guest.scopes.hint(room, "c:off"); // A custom room actually named "off".
  await adapter.apply(oldIndex);
  expect(guest.scopes.get(room)!.getView().config).toEqual({ mode: "custom", room: "off", rev: 0, by: "" });
  await guest.scopes.get(room)!.saveNow();
  expect((await adapter.snapshot()).folders[0].hint).toBe("c:off");
  expect(guest.broadcast).not.toHaveBeenCalled();

  const authored = { mode: "custom", room: "owner-provider", rev: 1, by: "owner" };
  expect(guest.handlers.get(room)!.receive(authored, "owner")).toBe(true);
  guest.scopes.hint(room, "off");
  await adapter.apply(oldIndex);
  expect((await adapter.snapshot()).folders[0].hint).toBe("c:off");
  await guest.scopes.get(room)!.saveNow();
  const saved = (await adapter.snapshot()).folders[0];
  expect(saved.cfg).toEqual(authored);
  expect(saved).not.toHaveProperty("hint");
  expect(guest.handlers.get(room)!.current()).toEqual(authored);
});

it("prefers a hint that restored a checkpoint to a newer Off hint on either device", async () => {
  const { open } = devices();
  const owner = open("owner");
  const folder = createFolder("Team");
  const room = folder.roomId!;
  const scope = owner.scopes.get(room)!;
  await scope.restoreNow();
  scope.configure("custom", "team-provider");
  await fileNote("draft", folder.id, "Saved notes");
  await scope.saveNow();
  owner.stop();

  const guest = open("guest", false);
  guest.scopes.hint(room, "c:team-provider");
  joinFolder(room, "Team");
  await guest.scopes.get(room)!.restoreNow();
  const index = createVaultAdapter();
  const verified = await index.snapshot();
  expect(verified.folders[0]).toMatchObject({ hint: "c:team-provider", hintVerified: true });
  guest.scopes.hint(room, "off");
  expect((await index.snapshot()).folders[0]).toEqual(verified.folders[0]);
  guest.stop();

  const other = open("other", false);
  other.scopes.hint(room, "off");
  joinFolder(room, "Team");
  const off = await index.snapshot();
  expect(off.folders).toEqual([]);
  const { hintVerified: _verified, ...folderMeta } = verified.folders[0];
  off.folders.push({ ...folderMeta, hint: "off", hintAt: verified.folders[0].hintAt! + 100 });
  for (const merged of [index.merge(off, verified), index.merge(verified, off)]) {
    expect(merged.folders[0]).toMatchObject({ hint: "c:team-provider", hintVerified: true });
  }
  const unverified = structuredClone(verified);
  delete unverified.folders[0].hintVerified;
  expect(index.merge(off, unverified).folders[0].hint).toBe("off");
  await index.apply(verified);
  expect(other.scopes.get(room)!.getView().config).toMatchObject({ mode: "custom", room: "team-provider", by: "" });
  await other.scopes.get(room)!.restoreNow();
  expect(await loadNote("draft")).toBe("Saved notes");
});

it("publishes a provider switch only after the new room accepts the complete folder", async () => {
  const { open, folderProvider } = devices();
  const owner = open("owner");
  const folder = createFolder("Work");
  const room = folder.roomId!;
  const scope = owner.scopes.get(room)!;
  const index = createVaultAdapter();
  await fileNote("draft", folder.id, "original");
  expect((await index.snapshot()).folders).toEqual([]);
  await scope.saveNow();
  await owner.index.saveNow();
  const original = (await index.snapshot()).folders[0].cfg;
  const slot = (await deriveEscrowKeys("tc-note", room)).slot;
  folderProvider.quota.add(slot);
  scope.configure("custom", "new-provider");
  await saveNote("draft", "draft", "after the switch");
  await scope.saveNow();
  await owner.index.saveNow();
  expect((await index.snapshot()).folders[0].cfg).toEqual(original);
  owner.stop();

  const reader = open("reader");
  await reader.index.restoreNow();
  const restored = reader.scopes.get(room)!;
  await restored.restoreNow();
  expect(restored.getView().config).toEqual(original);
  expect(await loadNote("draft")).toBe("original");
  reader.stop();

  folderProvider.quota.clear();
  const resumed = open("owner", true, owner.storage);
  await resumed.scopes.get(room)!.saveNow();
  await resumed.index.saveNow();
  const client = new EscrowClient(folderProvider, "new-provider");
  try {
    await client.waitForProvider(1000);
    const copy = await client.fetchLatest("tc-note", room);
    expect(JSON.parse(new TextDecoder().decode(copy!.plaintext)).notes[0].markdown).toBe("after the switch");
    expect((await index.snapshot()).folders[0].cfg?.room).toBe("new-provider");
  } finally { client.dispose(); }
});
