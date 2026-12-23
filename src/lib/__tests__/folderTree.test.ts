import { memoryStorage } from "@tik-choco/mistvault/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { folderPath, moveFolder, sharedFolderFor, sharedPageOf, sharePage, stopSharingFolder, stopSharingPage } from "../folderTree";
import { createFolder, createNote, listFolders, listNotes, setFolderRoom, setNoteFolder, type Folder } from "../mistlib";

beforeEach(() => { vi.stubGlobal("localStorage", memoryStorage()); });
afterEach(() => vi.unstubAllGlobals());

const get = (id: string) => listFolders().find(folder => folder.id === id)!;
const share = (folder: Folder) => { setFolderRoom(folder.id, folder.roomId!); };

it("moves folders but never into themselves", () => {
  const a = createFolder("a");
  const b = createFolder("b", a.id);
  const c = createFolder("c", b.id);
  expect(moveFolder(a.id, c.id)).toBe(false);
  expect(moveFolder(a.id, a.id)).toBe(false);
  expect(moveFolder(c.id, null)).toBe(true);
  expect(get(c.id)).toMatchObject({ parentId: null, roomId: c.roomId });
  expect(folderPath(listFolders(), b.id).map(folder => folder.name)).toEqual(["a", "b"]);
});

it("gives a folder leaving a shared parent new private rooms all the way down", () => {
  const team = createFolder("team");
  const child = createFolder("child", team.id);
  const deep = createFolder("deep", child.id);
  share(team);
  expect(sharedFolderFor(listFolders(), deep.id)?.id).toBe(team.id);
  const revoked: string[] = [];
  expect(moveFolder(child.id, null, folder => revoked.push(folder.id))).toBe(true);
  expect(revoked).toEqual([child.id, deep.id]);
  expect(get(child.id).roomId).not.toBe(child.roomId);
  expect(get(deep.id).roomId).not.toBe(deep.roomId);
  expect(get(deep.id).parentId).toBe(child.id);
  expect(sharedFolderFor(listFolders(), deep.id)).toBeUndefined();
});

it("stops sharing everything inside and stays in place", () => {
  const home = createFolder("home");
  const team = createFolder("team", home.id);
  const child = createFolder("child", team.id);
  share(team);
  expect(stopSharingFolder(team.id)).toBe(true);
  expect(get(team.id)).toMatchObject({ parentId: home.id, shared: false });
  expect(get(team.id).roomId).not.toBe(team.roomId);
  expect(get(child.id)).toMatchObject({ parentId: team.id });
  expect(get(child.id).roomId).not.toBe(child.roomId);
});

it("leaves a shared parent when its own sharing stops", () => {
  const team = createFolder("team");
  const child = createFolder("child", team.id);
  share(team);
  share(child);
  expect(stopSharingFolder(child.id)).toBe(true);
  expect(get(child.id).parentId).toBeNull();
  expect(sharedFolderFor(listFolders(), child.id)).toBeUndefined();
});

it("shares one page without its neighbours and puts it back afterwards", () => {
  const home = createFolder("home");
  createNote("page", "Page");
  createNote("other", "Other");
  setNoteFolder("page", home.id);
  setNoteFolder("other", home.id);
  const wrapper = sharePage(listNotes().find(note => note.id === "page")!);
  expect(wrapper).toMatchObject({ parentId: home.id, shared: true, name: "Page" });
  expect(sharedPageOf(wrapper, listNotes(), listFolders())).toBe("page");
  expect(sharedFolderFor(listFolders(), home.id)).toBeUndefined();
  // With a second note in it, it is an ordinary shared folder.
  setNoteFolder("other", wrapper.id);
  expect(sharedPageOf(wrapper, listNotes(), listFolders())).toBeNull();
  setNoteFolder("other", home.id);

  expect(stopSharingPage(wrapper.id)).toBe(true);
  expect(listFolders().map(folder => folder.id)).toEqual([home.id]);
  expect(listNotes().find(note => note.id === "page")?.folderId).toBe(home.id);
});

it("keeps notes others added to a shared page", () => {
  createNote("page", "Page");
  createNote("other", "Other");
  const wrapper = sharePage(listNotes().find(note => note.id === "page")!);
  setNoteFolder("other", wrapper.id);
  expect(stopSharingPage(wrapper.id)).toBe(true);
  expect(listNotes().map(note => note.id).sort()).toEqual(["other", "page"]);
});
