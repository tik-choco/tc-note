import { afterEach, expect, it, vi } from "vitest";
import { memoryStorage } from "@tik-choco/mistvault/testing";
import { applyFolderRecord, folderEntries } from "../folderRecords";
import { createFolder, listNotes, loadNote, saveNote, setNoteFolder } from "../mistlib";
import { createFolderVaultAdapter } from "../vault/adapter";

const blobs = vi.hoisted(() => new Map<string, Uint8Array>());
vi.mock("@tik-choco/mistlib-web", () => ({
  storage_add: async (_name: string, bytes: Uint8Array) => {
    const cid = `note-${blobs.size}`;
    blobs.set(cid, bytes.slice());
    return cid;
  },
  storage_get: async (cid: string) => blobs.get(cid)!,
}));
vi.mock("../mistNode", () => ({ ensureMistNode: async () => {} }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("respects an unfiled move on vault restore just as it does in the live room", async () => {
  const owner = memoryStorage();
  vi.stubGlobal("localStorage", owner);
  const clock = vi.spyOn(Date, "now");
  const now = Date.now();
  clock.mockReturnValue(now);
  const folder = createFolder("Shared");
  await saveNote("n", "Draft", "shared version");
  setNoteFolder("n", folder.id);
  const offlinePeer = memoryStorage();
  for (let i = 0; i < owner.length; i++) {
    const key = owner.key(i)!;
    offlinePeer.setItem(key, owner.getItem(key)!);
  }
  clock.mockReturnValue(now + 1000);
  setNoteFolder("n", null);
  await saveNote("n", "Draft", "private revision");

  vi.stubGlobal("localStorage", offlinePeer);
  clock.mockReturnValue(now + 2000);
  await saveNote("n", "Draft", "offline edit in shared folder");
  const wire = await folderEntries(folder).find(entry => entry.key === "n:n")!.read();
  const checkpoint = await createFolderVaultAdapter(folder.roomId!).snapshot();

  vi.stubGlobal("localStorage", owner);
  await applyFolderRecord(folder.roomId!, wire);
  expect(listNotes()[0].folderId).toBeNull();
  const restore = createFolderVaultAdapter(folder.roomId!);
  await restore.apply(restore.merge(await restore.snapshot(), checkpoint));

  expect({ folderId: listNotes()[0].folderId, markdown: await loadNote("n") })
    .toEqual({ folderId: null, markdown: "private revision" });
});
