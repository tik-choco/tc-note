import { acknowledgeFolder } from "./__tests__/checkpointFixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const blobs = vi.hoisted(() => ({ values: new Map<string, Uint8Array>(), serial: 0, add: vi.fn(), get: vi.fn() }));
vi.mock("@tik-choco/mistlib-web", () => ({ storage_add: blobs.add, storage_get: blobs.get }));
vi.mock("../mistNode", () => ({ ensureMistNode: vi.fn(async () => ({})) }));

import { createFolder, deleteFolder, deleteNote, listFolders, listNotes, renameFolder, restoreFolder,
  restoreNote, saveNote, toggleFavorite, setNoteFavorite, setNoteFolder } from "../mistlib";
import { createVaultAdapter, type VaultNote, type VaultState } from "./adapter";
import { TOMBSTONE_RETENTION_MS } from "./metadata";

class MemoryStorage implements Storage {
  private values = new Map<string, string>();
  failNextKey: string | null = null;
  get length(): number { return this.values.size; }
  clear(): void { this.values.clear(); }
  getItem(key: string): string | null { return this.values.get(key) ?? null; }
  key(index: number): string | null { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string): void { this.values.delete(key); }
  setItem(key: string, value: string): void {
    if (this.failNextKey === key) { this.failNextKey = null; throw new Error("quota"); }
    this.values.set(key, String(value));
  }
}

const now = Date.UTC(2026, 10, 14);
let storage: MemoryStorage;

function storeBlob(bytes: Uint8Array): string {
  const cid = `cid-${++blobs.serial}`;
  blobs.values.set(cid, new Uint8Array(bytes));
  return cid;
}

function note(id: string, updatedAt: number, markdown = id): VaultNote {
  return { id, title: id, markdown, folderId: null, favorite: false, updatedAt, history: [] };
}

function state(notes: VaultNote[] = []): VaultState {
  return { schema: "tc-note/vault/1", notes, folders: [], tombstones: { notes: {}, folders: {} } };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  storage = new MemoryStorage();
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("window", new EventTarget());
  blobs.values.clear();
  blobs.serial = 0;
  blobs.add.mockReset().mockImplementation(async (_name: string, bytes: Uint8Array) => storeBlob(bytes));
  blobs.get.mockReset().mockImplementation(async (cid: string) => {
    const value = blobs.values.get(cid);
    if (!value) throw new Error(`Missing blob ${cid}`);
    return new Uint8Array(value);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});


describe('vault persistence regressions', () => {
  it('preserves newer legacy folder names against stale remote copies', async () => {
    storage.setItem('tc-note:folders', JSON.stringify([{id:'f', name:'Renamed offline before upgrade', parentId:null}]));
    const adapter = createVaultAdapter();
    const remote = state();
    remote.folders = [{id:'f', name:'Old name from another device', parentId:null, updatedAt:now-86400000}];
    await adapter.apply(remote);
    expect(listFolders()[0].name).toBe('Renamed offline before upgrade');
  });

  it('rolls back every store when quota is exceeded during restore', async () => {
    await saveNote('n', 'Title', 'original');
    await acknowledgeFolder(createFolder('F'.repeat(2000)).roomId!);
    const adapter = createVaultAdapter();
    const before = await adapter.snapshot();
    const rawBefore = Object.fromEntries(['tc-note:index','tc-note:folders','tc-note:history','tc-note:vault-tombstones-v1'].map(k=>[k,storage.getItem(k)]));
    const usage = () => Array.from({length:storage.length},(_,i)=>storage.getItem(storage.key(i)!)!.length).reduce((a,b)=>a+b,0);
    const quota = usage()+2200;
    let failedKey: string | undefined;
    const set = storage.setItem.bind(storage);
    storage.setItem = (key, value) => {
      if (usage() - (storage.getItem(key)?.length ?? 0) + value.length > quota) { failedKey=key; throw new Error('quota exceeded'); }
      set(key,value);
    };
    const remote = structuredClone(before);
    remote.notes[0].title = 'T'.repeat(1800);
    remote.notes[0].updatedAt += 10;
    remote.notes[0].history = Array.from({length:100}, (_,i)=>({at:now-i,markdown:'version '+i}));
    remote.folders[0].name = 'F';
    remote.folders[0].updatedAt += 10;
    await expect(adapter.apply(remote)).rejects.toThrow('quota');
    expect(failedKey).toBe('tc-note:history');
    expect(Object.fromEntries(Object.keys(rawBefore).map(k=>[k,storage.getItem(k)]))).toEqual(rawBefore);
  });

  it('does not accept timestamps that permanently prevent edits and deletion', async () => {
    const adapter = createVaultAdapter();
    const invalid = state([note('n', Number.MAX_SAFE_INTEGER)]);
    expect(() => adapter.parse(invalid)).toThrow('timestamp');
    expect(() => adapter.apply(invalid)).toThrow('timestamp');
    await adapter.apply(state([note('n', now)]));
    const editable = await saveNote('n','Updated title','edited').then(()=>true,()=>false);
    let deletable = true;
    try { deleteNote('n'); } catch { deletable = false; }
    expect({editable,deletable}).toEqual({editable:true,deletable:true});
  });

  it('merges the same inputs identically across a tombstone retention boundary', () => {
    const adapter = createVaultAdapter();
    const local = state();
    local.tombstones.notes.deleted = now - TOMBSTONE_RETENTION_MS + 1;
    const remote = state([note('unrelated',now)]);
    const first = adapter.merge(local,remote);
    vi.setSystemTime(now+2);
    expect(adapter.merge(local,remote)).toEqual(first);
  });

  it('keeps five supported 4 MiB attachments within the main slot limit after compression', async () => {
    const adapter = createVaultAdapter();
    const bytes = new Uint8Array(4 * 1024 * 1024);
    for (let offset = 0; offset < bytes.length; offset += 65536) crypto.getRandomValues(bytes.subarray(offset, offset + 65536));
    const chunks: string[] = [];
    for (let offset = 0; offset < bytes.length; offset += 8192) chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 8192)));
    const binary = btoa(chunks.join(''));
    for(let i=0;i<5;i++) await saveNote('n'+i,'Attachment '+i,'[file.bin](data:application/octet-stream;base64,'+binary+')');
    const snapshot = await adapter.snapshot();
    const compressedSize = (await new Response(new Blob([JSON.stringify(snapshot)]).stream()
      .pipeThrough(new CompressionStream('gzip'))).arrayBuffer()).byteLength;
    expect(new TextEncoder().encode(JSON.stringify(snapshot)).byteLength).toBeLessThan(8 * 1024 * 1024);
    expect(compressedSize).toBeLessThan(32*1024*1024 - 64*1024);
    expect(adapter.parts?.list(snapshot).length).toBeGreaterThan(0);
  });

  it('notifies for every shared-data mutation and avoids notifications for apply', async () => {
    const adapter=createVaultAdapter();
    const changed=vi.fn();
    const stop=adapter.subscribe(changed);
    const check=async(action:()=>unknown)=>{changed.mockClear();await action();expect(changed).toHaveBeenCalled();};
    let folder: ReturnType<typeof createFolder>;
    await check(()=>{folder=createFolder('Folder');});
    await check(()=>saveNote('n','Title','body'));
    await check(()=>setNoteFavorite('n',true));
    await check(()=>toggleFavorite('n'));
    await check(()=>saveNote('n','New title','edited body')); 
    await check(()=>setNoteFolder('n',folder!.id));
    await check(()=>renameFolder(folder!.id,'Renamed'));
    const meta=listNotes()[0];
    await check(()=>deleteNote('n'));
    await check(()=>restoreNote(meta));
    await check(()=>deleteFolder(folder!.id));
    await check(()=>restoreFolder(folder!));
    changed.mockClear();
    const remote=state([note('remote',now+100)]);
    await adapter.apply(remote);
    expect(changed).not.toHaveBeenCalled();
    stop();
  });
});
