import { createVault, saveSettings, scopeInviteParam } from "@tik-choco/mistvault";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryProvider, memoryStorage } from "@tik-choco/mistvault/testing";
import { createFolder, joinFolder, listFolders, loadNote, saveNote, setFolderRoom, setNoteFolder } from "../mistlib";
import { createVaultAdapter } from "../vault/adapter";
import { createNoteScopeVaults } from "../vault/scopes";

const blobs = vi.hoisted(() => new Map<string, Uint8Array>());
vi.mock("@tik-choco/mistlib-web", () => ({
  storage_add: async (_name: string, bytes: Uint8Array) => {
    const cid = `note-${blobs.size}`;
    blobs.set(cid, bytes.slice());
    return cid;
  },
  storage_get: async (cid: string) => blobs.get(cid)!,
}));
vi.mock("../mistNode", () => ({
  ensureMistNode: async () => {}, currentNodeId: () => "self", createSharedMistNode: vi.fn(),
}));

afterEach(() => vi.unstubAllGlobals());

it("remembers the provider from a working custom invite in the joiner's personal backup", async () => {
  const personal = new MemoryProvider();
  const custom = new MemoryProvider();
  const providerRoom = "auto"; // Deliberately a literal custom room name.
  const personalRoom = "personal-backup";
  function device(nodeId: string) {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    saveSettings({ v: 1, code: "tcv1-aaaaaaaaaaaaaaaaaaaaaaaaaa", mode: "custom", room: personalRoom, rev: 1 }, storage);
    return {
      storage, scopes: createNoteScopeVaults({ nodeId, storage,
        transportFor: room => room === providerRoom ? custom : personal }),
    };
  }
  const owner = device("owner");
  const stopOwner = owner.scopes.start();
  let room: string;
  let invite: string;
  try {
    const folder = createFolder("Team");
    room = folder.roomId!;
    setFolderRoom(folder.id, room);
    const scope = owner.scopes.get(room)!;
    await scope.restoreNow();
    expect(scope.configure("custom", providerRoom)).toBe(true);
    await saveNote("team-note", "Team note", "Owner's checkpoint");
    setNoteFolder("team-note", folder.id);
    await scope.saveNow();
    expect(scope.getView().lastSeq).toBe(1);
    invite = scopeInviteParam(scope.getView().config);
    expect(invite).toBe("c:auto");
  } finally {
    stopOwner();
  }

  const joiner = device("joiner");
  joiner.scopes.hint(room, invite);
  const stopJoiner = joiner.scopes.start();
  const index = createVault({ adapter: createVaultAdapter(), storage: joiner.storage, transport: personal });
  try {
    joinFolder(room, "Joining");
    await joiner.scopes.get(room)!.restoreNow();
    expect(await loadNote("team-note")).toBe("Owner's checkpoint");
    await index.saveNow();
    expect(index.getView().lastSeq).toBe(1);
  } finally {
    index.dispose();
    stopJoiner();
  }

  const reader = device("joiner-new-device");
  const stopReader = reader.scopes.start();
  const restoredIndex = createVault({ adapter: createVaultAdapter(), storage: reader.storage, transport: personal });
  try {
    await restoredIndex.restoreNow();
    expect(listFolders()).toMatchObject([{ name: "Team", roomId: room }]);
    await reader.scopes.get(room)!.restoreNow();
    expect(await loadNote("team-note")).toBe("Owner's checkpoint");
  } finally {
    restoredIndex.dispose();
    stopReader();
  }
});
