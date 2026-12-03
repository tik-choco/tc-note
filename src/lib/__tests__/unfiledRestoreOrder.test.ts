import { createVault, EscrowClient, saveSettings } from "@tik-choco/mistvault";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryProvider, memoryStorage } from "@tik-choco/mistvault/testing";
import { createFolder, listNotes, loadNote, saveNote, setNoteFolder } from "../mistlib";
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

it("keeps a note moved out of Unfiled when a second device restores the folder before the personal index", async () => {
  const provider = new MemoryProvider();
  const newStorage = () => {
    const storage = memoryStorage();
    saveSettings({ v: 1, code: "tcv1-aaaaaaaaaaaaaaaaaaaaaaaaaa", mode: "custom", room: "personal-backup", rev: 1 }, storage);
    return storage;
  };
  function device(nodeId: string, storage: Storage) {
    vi.stubGlobal("localStorage", storage);
    const scopes = createNoteScopeVaults({ nodeId, storage, transportFor: () => provider });
    let index: ReturnType<typeof createVault> | undefined;
    const stop = scopes.start();
    return {
      scopes,
      personal: () => index ??= createVault({ adapter: createVaultAdapter(), storage, transport: provider }),
      stop: () => { index?.dispose(); stop(); },
    };
  }

  const writerStorage = newStorage();
  const peerStorage = newStorage();
  const writer = device("writer", writerStorage);
  const folder = createFolder("Projects");
  const room = folder.roomId!;
  try {
    await saveNote("draft", "Draft", "Unfiled original");
    await writer.scopes.get(room)!.saveNow();
    await writer.personal().saveNow();
  } finally {
    writer.stop();
  }
  const peer = device("peer", peerStorage);
  try {
    await peer.personal().restoreNow();
    await peer.scopes.get(room)!.restoreNow();
    expect(listNotes()).toMatchObject([{ id: "draft", folderId: null }]);
  } finally {
    peer.stop();
  }

  const resumedWriter = device("writer", writerStorage);
  const client = new EscrowClient(provider, "personal-backup");
  try {
    setNoteFolder("draft", folder.id);
    await saveNote("draft", "Draft", "Revised after filing");
    await resumedWriter.scopes.get(room)!.saveNow();
    await resumedWriter.personal().saveNow();
    expect(await client.waitForProvider(1000)).toBe(true);
    const head = (await client.fetchLatest("tc-note", room))!;
    expect(JSON.parse(new TextDecoder().decode(head.plaintext)).notes).toContainEqual(
      expect.objectContaining({ id: "draft", markdown: "Revised after filing" }),
    );
  } finally {
    client.dispose();
    resumedWriter.stop();
  }

  const resumedPeer = device("peer", peerStorage);
  const readAfterSave = new EscrowClient(provider, "personal-backup");
  try {
    // The two vaults can be restored independently. Check the folder first
    // while the peer still has the older Unfiled copy.
    const scope = resumedPeer.scopes.get(room)!;
    await scope.restoreNow();
    await scope.saveNow();
    await resumedPeer.personal().restoreNow();
    await scope.restoreNow();
    expect(await readAfterSave.waitForProvider(1000)).toBe(true);
    const head = (await readAfterSave.fetchLatest("tc-note", room))!;
    expect({
      restoredBody: await loadNote("draft"),
      backedUpBodies: JSON.parse(new TextDecoder().decode(head.plaintext)).notes.map(
        (note: { markdown: string }) => note.markdown,
      ),
    }).toEqual({ restoredBody: "Revised after filing", backedUpBodies: ["Revised after filing"] });
  } finally {
    readAfterSave.dispose();
    resumedPeer.stop();
  }
});
