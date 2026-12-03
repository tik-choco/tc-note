import { DELIVERY_RELIABLE, EVENT_PEER_CONNECTED, EVENT_PEER_DISCONNECTED, EVENT_RAW } from "@tik-choco/mistlib-web";
import type { MistNodeLike } from "@tik-choco/mistai";
import { createSharedMistNode, currentNodeId } from "./mistNode";
import { subscribeNoteChanges } from "./noteChanges";
import { applyFolderRecord, folderEntries, getBlob, putBlob, syncFolders, validRoom,
  type FolderRecord, type RecordEntry } from "./folderRecords";
import type { Folder } from "./mistlib";
import { readTombstones, validTimestamp } from "./vault/metadata";
import { retiredFolders } from "./vault/folderLifecycle";
import { readRotations } from "./vault/indexMetadata";

const LIMIT = 48 * 1024;
const MAX_BLOB = 128 * 1024 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const json = (value: unknown) => encoder.encode(JSON.stringify(value));
const tagged = (tag: number, data: Uint8Array) => {
  const frame = new Uint8Array(data.length + 1);
  frame[0] = tag;
  frame.set(data, 1);
  return frame;
};
const JSON_CHANNEL = 0x46;
const DOC_CHANNEL = 0x59;

export interface VaultCfgHandler {
  receive(cfg: unknown, from: string): boolean;
  current(): unknown | null;
}

interface FolderSyncOptions {
  nodeId(): string;
  createNode(id: string): MistNodeLike;
  folders(): Folder[];
  entries(folder: Folder): RecordEntry[];
  apply(room: string, record: FolderRecord): Promise<boolean>;
  subscribe(cb: () => void): () => void;
}

type EventHandler = Parameters<MistNodeLike["onEvent"]>[0];
type Status = "connecting" | "connected" | "error";
type Digest = Record<string, [number, string]>;
interface Room {
  id: string;
  folder: Folder;
  node: MistNodeLike;
  ready: Promise<void>;
  status: Status;
  peers: Set<string>;
  sent: Map<string, string>;
  hashes: Map<string, { fingerprint: string; hash: Promise<string> }>;
  docs: Map<string, EventHandler>;
  queue: Promise<void>;
  pending: number;
  observed: Map<string, string>;
  broadcastTimer?: ReturnType<typeof setTimeout>;
  broadcasts: number;
}

export class FolderSync {
  private options: FolderSyncOptions;
  private rooms = new Map<string, Room>();
  private configs = new Map<string, VaultCfgHandler>();
  private listeners = new Set<() => void>();
  private active: string | null = null;
  private unsubscribe?: () => void;
  private heartbeat?: ReturnType<typeof setInterval>;

  constructor(options: FolderSyncOptions) { this.options = options; }

  start() {
    if (this.unsubscribe) return;
    this.unsubscribe = this.options.subscribe(() => this.changed());
    this.reconcile();
    this.heartbeat = setInterval(() => {
      this.reconcile();
      for (const room of this.rooms.values()) if (room.peers.size) this.hello(room, null);
    }, 30000);
  }

  prioritize(roomId: string | null) {
    this.active = roomId;
    if (this.unsubscribe) this.reconcile();
  }

  subscribe(cb: () => void) { this.listeners.add(cb); return () => { this.listeners.delete(cb); }; }
  private emit() { for (const cb of this.listeners) cb(); }
  livePeers(roomId: string) { return [...(this.rooms.get(roomId)?.peers ?? [])].sort(); }
  status(roomId: string) { return this.rooms.get(roomId)?.status ?? null; }
  isWriter(roomId: string) { return this.livePeers(roomId).every(peer => this.options.nodeId() <= peer); }

  setVaultCfgHandler(roomId: string, handler: VaultCfgHandler) {
    this.configs.set(roomId, handler);
    const room = this.rooms.get(roomId);
    if (room?.peers.size) {
      this.sendConfig(room, null);
      this.hello(room, null);
    }
    return () => { if (this.configs.get(roomId) === handler) this.configs.delete(roomId); };
  }
  broadcastVaultCfg(roomId: string, cfg: unknown) {
    const room = this.rooms.get(roomId);
    if (room) this.sendJson(room, null, { ch: "vault-cfg", cfg });
  }

  private changed() {
    for (const room of this.rooms.values()) {
      const current = this.fingerprints(room.folder);
      if (current.size === room.observed.size && [...current].every(([key, fingerprint]) => room.observed.get(key) === fingerprint)) continue;
      room.observed = current;
      clearTimeout(room.broadcastTimer);
      room.broadcastTimer = setTimeout(() => {
        room.broadcastTimer = undefined;
        room.broadcasts++;
        this.enqueue(room, async () => {
          try {
            if (room.peers.size) await this.sendRecords(room, null);
          } finally {
            room.broadcasts--;
            if (this.live(room)) this.reconcile();
          }
        }, true);
      }, 300);
    }
    // Rotation still revokes a room immediately, including any queued CID read.
    this.reconcile();
  }

  private reconcile() {
    const revoked = new Set(readRotations().map(rotation => rotation.oldRoomId));
    const folders = this.options.folders().filter(f => validRoom(f.roomId) && !revoked.has(f.roomId));
    const pending = (f: Folder) => {
      const room = this.rooms.get(f.roomId!);
      return Number(!!(room?.broadcastTimer || room?.broadcasts));
    };
    folders.sort((a, b) => pending(b) - pending(a) || Number(b.roomId === this.active) - Number(a.roomId === this.active)
      || (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || (a.id < b.id ? -1 : 1));
    const liveIds = new Set(folders.map(f => f.id));
    const retired = [...retiredFolders().values()].filter(({ folder }) => !liveIds.has(folder.id) && !revoked.has(folder.roomId!))
      .sort((a, b) => b.at - a.at).map(({ folder }) => folder);
    const wanted = new Map([...folders, ...retired].slice(0, 32).map(f => [f.roomId!, f]));
    for (const room of this.rooms.values()) {
      if (!wanted.has(room.id) || room.status === "error") {
        if (!folders.some(f => f.id === room.folder.id)) {
          const at = readTombstones().folders[room.folder.id];
          if (at !== undefined) this.sendJson(room, null, { ch: "records",
            record: { kind: "removeRoot", id: room.folder.id, at } });
        }
        this.close(room);
      }
    }
    for (const [id, folder] of wanted) {
      const existing = this.rooms.get(id);
      if (existing) existing.folder = folder;
      else this.open(id, folder);
    }
  }

  private fingerprints(folder: Folder) {
    return new Map(this.options.entries(folder).map(e => [e.key, e.fingerprint]));
  }

  private open(id: string, folder: Folder) {
    const node = this.options.createNode(this.options.nodeId());
    const room: Room = { id, folder, node, ready: Promise.resolve(), status: "connecting",
      peers: new Set(), sent: new Map(), hashes: new Map(), docs: new Map(), queue: Promise.resolve(), pending: 0,
      observed: this.fingerprints(folder), broadcasts: 0 };
    this.rooms.set(id, room);
    node.onEvent((type, from, payload, eventRoom) => {
      // mistai filters events by this handle's room before calling its listener with three arguments.
      if ((eventRoom !== undefined && eventRoom !== id) || !this.live(room) || !from || from === this.options.nodeId()) return;
      if (type === EVENT_PEER_CONNECTED) {
        room.peers.add(from);
        this.hello(room, from, true);
        this.emit();
      } else if (type === EVENT_PEER_DISCONNECTED) {
        room.peers.delete(from);
        this.emit();
      } else if (type === EVENT_RAW && (payload instanceof Uint8Array || payload instanceof ArrayBuffer) && payload.byteLength < LIMIT) {
        this.receive(room, from, payload instanceof Uint8Array ? payload : new Uint8Array(payload));
      }
      if (type === EVENT_PEER_CONNECTED || type === EVENT_PEER_DISCONNECTED) {
        for (const handler of room.docs.values()) handler(type, from, payload, id);
      }
    });
    room.ready = (async () => {
      try {
        await node.init();
        if (!this.live(room)) { node.leaveRoom(); return; }
        await node.joinRoom(id);
        if (this.live(room)) room.status = "connected";
      } catch {
        if (this.live(room)) room.status = "error";
      }
      this.emit();
    })();
    this.emit();
  }

  private close(room: Room) {
    clearTimeout(room.broadcastTimer);
    this.rooms.delete(room.id);
    room.node.leaveRoom();
    this.emit();
  }

  private live(room: Room) { return this.rooms.get(room.id) === room; }
  private send(room: Room, to: string | null, frame: Uint8Array) {
    if (this.live(room) && frame.length < LIMIT) room.node.sendMessage(to, frame, DELIVERY_RELIABLE);
  }
  private sendJson(room: Room, to: string | null, value: unknown) {
    this.send(room, to, tagged(JSON_CHANNEL, json(value)));
  }
  private enqueue(room: Room, work: () => Promise<void>, localBroadcast = false) {
    if (!localBroadcast && room.pending >= 1024) return;
    room.pending++;
    room.queue = room.queue.then(async () => { if (this.live(room)) await work(); })
      .catch(() => { /* A bad frame or unavailable CID is retried by the next digest. */ })
      .finally(() => { room.pending--; });
  }

  private sendConfig(room: Room, to: string | null) {
    const cfg = this.configs.get(room.id)?.current();
    if (cfg != null) this.sendJson(room, to, { ch: "vault-cfg", cfg });
  }
  private hello(room: Room, to: string | null, reply = false) {
    const entries = this.options.entries(room.folder);
    void Promise.all(entries.map(async e => [e.key, [e.at, await this.hash(room, e)]] as const)).then(rows => {
      rows.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
      let digest: Digest = Object.create(null);
      let bytes = 0;
      let after = "";
      let last = "";
      for (const [key, revision] of rows) {
        const length = json([key, revision]).length + 2;
        if (bytes + length > LIMIT - 4096) {
          this.sendJson(room, to, { ch: "hello", v: 1, digest, after, through: last, reply: reply && !after });
          after = last;
          digest = Object.create(null);
          bytes = 0;
        }
        digest[key] = [revision[0], revision[1]];
        bytes += length;
        last = key;
      }
      this.sendJson(room, to, { ch: "hello", v: 1, digest, after, reply: reply && !after });
    }).catch(() => this.sendJson(room, to, { ch: "hello", v: 1, digest: {}, reply }));
  }

  private hash(room: Room, entry: RecordEntry) {
    const old = room.hashes.get(entry.key);
    if (old?.fingerprint === entry.fingerprint) return old.hash;
    const hash = crypto.subtle.digest("SHA-256", encoder.encode(entry.fingerprint)).then(bytes =>
      Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, "0")).join(""));
    room.hashes.set(entry.key, { fingerprint: entry.fingerprint, hash });
    return hash;
  }

  private async sendRecords(room: Room, to: string | null, digest?: Digest, after = "", through?: string) {
    for (const entry of this.options.entries(room.folder)) {
      if (!this.live(room)) return;
      if (entry.key <= after || (through && entry.key > through)) continue;
      if (!digest && room.sent.get(entry.key) === entry.fingerprint) continue;
      try {
        const peer = digest && Object.hasOwn(digest, entry.key) ? digest[entry.key] : undefined;
        if (peer && (peer[0] > entry.at || (peer[0] === entry.at && peer[1] === await this.hash(room, entry)))) continue;
        const record = await entry.read();
        const data = json({ ch: "records", record });
        if (data.length + 1 < LIMIT) this.send(room, to, tagged(JSON_CHANNEL, data));
        else if (data.length <= MAX_BLOB) {
          const cid = await putBlob(data, "folder-record.json");
          this.sendJson(room, to, { ch: "records", cid, size: data.length });
        }
        if (!digest) room.sent.set(entry.key, entry.fingerprint);
      } catch { /* Continue delivering other records if a local blob is missing. */ }
    }
  }

  private receive(room: Room, from: string, frame: Uint8Array) {
    try {
      if (frame[0] === DOC_CHANNEL) {
        const size = (frame[1] << 8) | frame[2];
        const addressSize = (frame[3] << 8) | frame[4];
        const offset = 5 + size + addressSize;
        if (!size || size > 1024 || addressSize > 1024 || frame.length <= offset) return;
        if (addressSize && decoder.decode(frame.subarray(5 + size, offset)) !== this.options.nodeId()) return;
        const note = decoder.decode(frame.subarray(5, 5 + size));
        room.docs.get(note)?.(EVENT_RAW, from, frame.subarray(offset), room.id);
        return;
      }
      if (frame[0] !== JSON_CHANNEL) return;
      const msg = JSON.parse(decoder.decode(frame.subarray(1)));
      if (!msg || typeof msg !== "object") return;
      if (msg.ch === "hello" && msg.v === 1 && msg.digest && typeof msg.digest === "object"
          && (msg.after === undefined || typeof msg.after === "string")
          && (msg.through === undefined || typeof msg.through === "string")
          && !Array.isArray(msg.digest) && Object.values(msg.digest).every(d => Array.isArray(d) && d.length === 2 && validTimestamp(d[0]) && typeof d[1] === "string" && /^[a-f0-9]{64}$/.test(d[1]))) {
        if (msg.reply === true) this.hello(room, from);
        this.sendConfig(room, from);
        this.enqueue(room, () => this.sendRecords(room, from, msg.digest, msg.after, msg.through));
      } else if (msg.ch === "vault-cfg") {
        const handler = this.configs.get(room.id);
        if (handler?.receive(msg.cfg, from)) this.sendConfig(room, null);
      } else if (msg.ch === "records") {
        this.enqueue(room, async () => {
          let record = msg.record;
          if (!record && Number.isSafeInteger(msg.size) && msg.size > 0 && msg.size <= MAX_BLOB) {
            const bytes = await getBlob(msg.cid);
            if (bytes.length !== msg.size || !this.live(room)) return;
            const large = JSON.parse(decoder.decode(bytes));
            if (large?.ch !== "records") return;
            record = large.record;
          }
          if (record && await this.options.apply(room.id, record)) {
            for (const other of this.rooms.values()) if (other !== room && other.peers.size) this.hello(other, null);
          }
        });
      } else if (msg.ch === "doc-open" && typeof msg.note === "string") {
        room.docs.get(msg.note)?.(EVENT_PEER_CONNECTED, from, null, room.id);
      } else if (msg.ch === "doc-cid" && (!msg.to || msg.to === this.options.nodeId()) && room.docs.has(msg.note) && Number.isSafeInteger(msg.size)
          && msg.size > 0 && msg.size <= MAX_BLOB) {
        const handler = room.docs.get(msg.note);
        this.enqueue(room, async () => {
          const bytes = await getBlob(msg.cid);
          if (this.live(room) && handler === room.docs.get(msg.note) && bytes.length === msg.size)
            handler?.(EVENT_RAW, from, bytes, room.id);
        });
      }
    } catch { /* Unknown/malformed control or Yjs frame. */ }
  }

  // A virtual note endpoint multiplexed onto the folder's single real handle.
  documentNode(note: string): MistNodeLike {
    const key = encoder.encode(note);
    let room: Room | undefined;
    let listener: EventHandler | undefined;
    let closed = false;
    return {
      init: async () => {},
      onEvent: cb => { listener = cb; },
      joinRoom: async id => {
        this.prioritize(id);
        room = this.rooms.get(id);
        if (!room || !listener) throw new Error("Folder room unavailable");
        await room.ready;
        if (closed) return;
        if (!this.live(room) || room.status !== "connected") throw new Error("Folder room unavailable");
        room.docs.set(note, listener);
        for (const peer of room.peers) listener(EVENT_PEER_CONNECTED, peer, null, id);
        this.sendJson(room, null, { ch: "doc-open", note });
      },
      leaveRoom: () => {
        closed = true;
        if (room?.docs.get(note) === listener) room?.docs.delete(note);
      },
      sendMessage: (to, bytes) => {
        if (!room || closed || !this.live(room) || !key.length || key.length > 1024) return;
        // Keep the sync handshake on the same reliable broadcast stream as document updates.
        // The recipient in the envelope limits step-2 replies to the requesting editor.
        const address = encoder.encode(to ?? "");
        if (address.length > 1024) return;
        const offset = 5 + key.length + address.length;
        if (bytes.length + offset >= LIMIT) {
          const current = room;
          if (bytes.length <= MAX_BLOB) void putBlob(bytes, "note-update.bin").then(cid => {
            if (!closed) this.sendJson(current, null, { ch: "doc-cid", note, cid, size: bytes.length, to });
          }).catch(() => {});
          return;
        }
        const frame = new Uint8Array(offset + bytes.length);
        frame.set([DOC_CHANNEL, key.length >> 8, key.length & 255, address.length >> 8, address.length & 255]);
        frame.set(key, 5);
        frame.set(address, 5 + key.length);
        frame.set(bytes, offset);
        this.send(room, null, frame);
      },
    };
  }

  dispose() {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    clearInterval(this.heartbeat);
    for (const room of this.rooms.values()) this.close(room);
  }
}

export const folderSync = new FolderSync({ nodeId: currentNodeId, createNode: createSharedMistNode,
  folders: syncFolders, entries: folderEntries, apply: applyFolderRecord, subscribe: subscribeNoteChanges });
export const setVaultCfgHandler = folderSync.setVaultCfgHandler.bind(folderSync);
export const broadcastVaultCfg = folderSync.broadcastVaultCfg.bind(folderSync);
export const livePeers = folderSync.livePeers.bind(folderSync);
export const isWriter = folderSync.isWriter.bind(folderSync);
