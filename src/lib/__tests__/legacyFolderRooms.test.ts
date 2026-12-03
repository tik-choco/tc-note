import { afterEach, expect, it, vi } from "vitest";
import { memoryStorage } from "@tik-choco/mistvault/testing";
import { migrateFolderRooms } from "../mistlib";
import { createVaultAdapter } from "../vault/adapter";

afterEach(() => vi.unstubAllGlobals());

it("can back up both legacy folders when they were linked to the same base room", async () => {
  const storage = memoryStorage();
  vi.stubGlobal("localStorage", storage);
  // Before folder-level sync, two folders could use the same base ID because
  // each note used its own derived room.
  storage.setItem("tc-note:folders", JSON.stringify([
    { id: "personal", name: "Personal", parentId: null, roomId: "shared-base", updatedAt: 100 },
    { id: "work", name: "Work", parentId: null, roomId: "shared-base", updatedAt: 200 },
  ]));

  const migrated = migrateFolderRooms();
  expect(migrated[0].roomId).toBe("shared-base");
  expect(migrated[1].roomId).toMatch(/^[0-9a-f-]{36}$/);
  expect(migrated.every(folder => folder.shared)).toBe(true);
  expect(migrateFolderRooms()).toEqual(migrated);
  await expect(createVaultAdapter().snapshot()).resolves.toMatchObject({
    folders: [expect.objectContaining({ id: "personal" }), expect.objectContaining({ id: "work" })],
  });
});
