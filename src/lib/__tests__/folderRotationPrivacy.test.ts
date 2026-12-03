import { afterEach, expect, it, vi } from "vitest";
import { memoryStorage } from "@tik-choco/mistvault/testing";
import { applyFolderRecord, folderEntries } from "../folderRecords";
import { createFolder, listFolders, setFolderRoom } from "../mistlib";
import { createFolderVaultAdapter } from "../vault/adapter";

afterEach(() => vi.unstubAllGlobals());

it("does not disclose a child's rotated room to existing participants in a shared parent", async () => {
  const owner = memoryStorage();
  vi.stubGlobal("localStorage", owner);
  const parent = createFolder("Team");
  const child = createFolder("Drafts", parent.id);
  setFolderRoom(parent.id, parent.roomId!);
  setFolderRoom(child.id, child.roomId!);
  const previous = owner.getItem("tc-note:folders")!;
  const parentVault = createFolderVaultAdapter(parent.roomId!);
  const stale = await parentVault.snapshot();
  const rotated = setFolderRoom(child.id, null).find(folder => folder.id === child.id)!;
  expect(rotated.roomId).not.toBe(child.roomId);
  expect(rotated.shared).toBe(false);
  expect(rotated.parentId).toBeNull();
  expect(folderEntries(child)).toEqual([]);
  await parentVault.apply(stale);
  const after = await parentVault.snapshot();
  expect(after.folders.map(f => f.id)).toEqual([parent.id]);
  expect(after.tombstones.folders[child.id]).toBeDefined();
  expect(JSON.stringify(after)).not.toContain(rotated.roomId);

  // Deliver the same child record the parent room would send on its next sync.
  const entry = folderEntries(parent).find(entry => entry.key === `f:${child.id}`);
  const record = await entry?.read();
  expect(record).toMatchObject({ kind: "removeChild", id: child.id });
  const participant = memoryStorage();
  participant.setItem("tc-note:folders", previous);
  vi.stubGlobal("localStorage", participant);
  if (record) await applyFolderRecord(parent.roomId!, record);

  expect(listFolders().map(folder => folder.roomId)).not.toContain(rotated.roomId);
  expect(listFolders().find(folder => folder.id === child.id)).toMatchObject({ roomId: child.roomId, parentId: null });
});
