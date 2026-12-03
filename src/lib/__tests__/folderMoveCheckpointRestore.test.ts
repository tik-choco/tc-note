import { createVault, deriveEscrowKeys, saveSettings } from "@tik-choco/mistvault";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryProvider, memoryStorage } from "@tik-choco/mistvault/testing";
import { createFolder, listNotes, loadNote, saveNote, setNoteFolder } from "../mistlib";
import { createFolderVaultAdapter, createVaultAdapter } from "../vault/adapter";
import { createNoteScopeVaults } from "../vault/scopes";

const blobs = vi.hoisted(() => new Map<string, Uint8Array>());
vi.mock("@tik-choco/mistlib-web", () => ({
  storage_add: async (_name: string, bytes: Uint8Array) => {
    const cid = `blob-${blobs.size}`;
    blobs.set(cid, bytes.slice());
    return cid;
  },
  storage_get: async (cid: string) => blobs.get(cid)!,
}));
vi.mock("../mistNode", () => ({
  ensureMistNode: async () => {},
  currentNodeId: () => "self",
  createSharedMistNode: vi.fn(),
}));

afterEach(() => vi.unstubAllGlobals());

it("restores an acknowledged destination after reading a retained source copy first", async () => {
  const personalProvider = new MemoryProvider();
  const projectsProvider = new MemoryProvider();
  function open(nodeId: string) {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    saveSettings({ v: 1, code: "tcv1-aaaaaaaaaaaaaaaaaaaaaaaaaa", mode: "custom", room: "personal", rev: 1 }, storage);
    const scopes = createNoteScopeVaults({
      nodeId, storage, transportFor: room => room === "projects-provider" ? projectsProvider : personalProvider,
    });
    const stop = scopes.start();
    const index = createVault({ adapter: createVaultAdapter(), storage, transport: personalProvider });
    return { scopes, index, close: () => { index.dispose(); stop(); } };
  }

  const writer = open("writer");
  const source = createFolder("Inbox");
  const destination = createFolder("Projects");
  const sourceSlot = (await deriveEscrowKeys("tc-note", source.roomId!)).slot;
  const destinationSlot = (await deriveEscrowKeys("tc-note", destination.roomId!)).slot;
  try {
    const from = writer.scopes.get(source.roomId!)!;
    const to = writer.scopes.get(destination.roomId!)!;
    await to.restoreNow();
    expect(to.configure("custom", "projects-provider")).toBe(true);
    await saveNote("draft", "Draft", "original in Inbox");
    setNoteFolder("draft", source.id);
    await from.saveNow();
    await to.saveNow();
    await writer.index.saveNow();
    expect(personalProvider.heads.get(sourceSlot)?.seq).toBe(1);
    expect(projectsProvider.heads.get(destinationSlot)?.seq).toBe(1);
    expect(writer.index.getView().lastSeq).toBeGreaterThan(0);

    projectsProvider.quota.add(destinationSlot);
    setNoteFolder("draft", destination.id);
    await saveNote("draft", "Draft", "acknowledged edit in Projects");
    await to.saveNow();
    expect(projectsProvider.heads.get(destinationSlot)?.seq).toBe(1);

    await saveNote("other", "Other note", "a later Inbox checkpoint");
    setNoteFolder("other", source.id);
    await from.saveNow();
    expect(personalProvider.heads.get(sourceSlot)?.seq).toBe(2);

    projectsProvider.quota.delete(destinationSlot);
    await to.saveNow();
    expect(projectsProvider.heads.get(destinationSlot)?.seq).toBe(2);
    // The original device is lost after Projects saves but before Inbox saves again.
  } finally {
    writer.close();
  }

  projectsProvider.online = false;
  const reader = open("reader");
  try {
    await reader.index.restoreNow();
    const from = reader.scopes.get(source.roomId!)!;
    await from.restoreNow();
    expect(await loadNote("draft")).toBe("original in Inbox");

    await saveNote("local", "Local draft", "an unsaved destination edit");
    setNoteFolder("local", destination.id);
    projectsProvider.online = true;
    projectsProvider.advertise();
    const to = reader.scopes.get(destination.roomId!)!;
    await to.restoreNow();
    expect(to.getView().lastSeq).toBe(2);
    expect(listNotes().find(note => note.id === "draft")?.folderId).toBe(destination.id);
    const departed = await createFolderVaultAdapter(source.roomId!).snapshot();
    expect(departed.moves?.draft).toBe(destination.id);
    expect(departed.notes.some(n => n.id === "draft")).toBe(false);
    await from.restoreNow();
    await to.restoreNow();

    expect({
      folderId: listNotes().find(note => note.id === "draft")?.folderId,
      markdown: await loadNote("draft"),
    }, JSON.stringify(to.getView())).toEqual({
      folderId: destination.id, markdown: "acknowledged edit in Projects",
    });
  } finally {
    reader.close();
  }
});

it("keeps the source while the destination is older and accepts the move at equal revision", async () => {
  vi.stubGlobal("localStorage", memoryStorage());
  const source = createFolder("Inbox");
  const destination = createFolder("Projects");
  await saveNote("draft", "Z", "first draft");
  setNoteFolder("draft", source.id);
  await saveNote("draft", "Z", "second draft");
  await saveNote("draft", "Z", "source body");
  const from = createFolderVaultAdapter(source.roomId!);
  const sourceCopy = await from.snapshot();
  const note = sourceCopy.notes[0];
  const to = createFolderVaultAdapter(destination.roomId!);
  const checkpoint = await to.snapshot();
  const moved = { ...note, folderId: destination.id, membershipAt: note.membershipAt! + 1,
    title: "A", markdown: "destination body", history: [], updatedAt: note.updatedAt - 1 };
  checkpoint.notes.push(moved);
  await expect(to.apply(checkpoint)).rejects.toThrow("Waiting for the source folder");
  expect(await loadNote("draft")).toBe("source body");
  moved.updatedAt = note.updatedAt;
  await to.apply(checkpoint);
  await from.apply(sourceCopy);
  expect(listNotes()[0].folderId).toBe(destination.id);
  expect(await loadNote("draft")).toBe("destination body");
});
