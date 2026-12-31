import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import {
  CollabSession,
  clampUserName,
  normalizeColor,
  type CollabStatus,
  type CollabUser,
  type PeerInfo,
} from "../lib/collab";
import { forgetOrigins, originsSince, reconcileBlockIds, type BlockAnchor, type BlockOrigins, type BlockReconciliation } from "../lib/blockDiff";
import { joinBlocks } from "../lib/blocks";
import { loadAppSettings } from "../lib/appSettings";
import { translate } from "../lib/i18n";
import { folderSync } from "../lib/folderSync";
import { currentNodeId } from "../lib/mistNode";
import { setRevisedItem } from "../lib/dataRevisions";

const USER_KEY = "tc-note:collab-user";
const PALETTE = ["#f97316", "#22c55e", "#3b82f6", "#a855f7", "#ec4899", "#14b8a6"];
// Allow an existing editor to answer the initial Yjs sync request before seeding.
const SEED_FALLBACK_DELAY_MS = 500;

function colorFor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  return PALETTE[hash % PALETTE.length];
}

function loadOrCreateUser(): CollabUser {
  try {
    const raw = localStorage.getItem(USER_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<CollabUser>;
      if (typeof parsed.name === "string" && typeof parsed.color === "string") {
        return { name: clampUserName(parsed.name), color: normalizeColor(parsed.color) };
      }
    }
  } catch {
    // fall through to generating a fresh identity
  }
  const n = Math.floor(Math.random() * 900 + 100);
  const name = translate(loadAppSettings().language, "useCollab.guestName", { n });
  const user: CollabUser = { name, color: colorFor(name) };
  try {
    localStorage.setItem(USER_KEY, JSON.stringify(user));
  } catch {
    // localStorage unavailable (private mode etc.) — identity just won't persist
  }
  return user;
}

/**
 * When a remote doc update rebuilds every block, keep the block the local user
 * is *actively editing* at its in-progress value instead of the incoming
 * remote one, so a peer's edit elsewhere can't stomp the caret/keystrokes in
 * the block under the cursor.
 *
 * The active block is matched by its stable id, not its array index — a peer's
 * concurrent insert/delete may have shifted its position between `localIds`
 * (the ids parallel to what's on screen) and `remoteIds` (the order the update
 * carries). The local value is only substituted when it actually diverges from
 * what was last synced for that slot (`lastSyncedValues`): an *untouched*
 * active block should still pick up remote edits normally, and a divergence is
 * what tells "user has unsynced keystrokes here" apart from "nothing local to
 * protect". Returns a fresh array only when it substitutes; otherwise the
 * input `remoteBlocks` is returned unchanged.
 *
 * Pure and exported for direct testing — the hook can't be rendered under this
 * project's DOM-less test setup, so this is where the id-based preservation
 * contract is pinned down.
 */
export function preserveActiveEdit(
  remoteBlocks: string[],
  remoteIds: string[],
  activeIndex: number | null,
  localIds: string[],
  localValues: string[],
  lastSyncedValues: string[],
): string[] {
  if (activeIndex === null || activeIndex >= localIds.length) return remoteBlocks;
  const activeId = localIds[activeIndex];
  const newIdx = remoteIds.indexOf(activeId);
  const localValue = localValues[activeIndex];
  const lastSynced = lastSyncedValues[activeIndex];
  if (newIdx === -1 || localValue === undefined || localValue === lastSynced) return remoteBlocks;
  const next = remoteBlocks.slice();
  next[newIdx] = localValue;
  return next;
}

/** Where a block (being edited, or selected) is once `remoteIds` is on screen,
 * or null when it is gone: the editor then closes, rather than carry on in
 * whichever block took over its position. */
export function followBlock(index: number | null, localIds: string[], remoteIds: string[]): number | null {
  if (index === null) return null;
  const next = remoteIds.indexOf(localIds[index]);
  return next < 0 ? null : next;
}

/** Until the first sync the blocks on screen have ids of their own. This gives
 * them the ids of the same blocks in the shared document. */
export function adoptJoinIds(localIds: string[], localValues: string[], remoteIds: string[], remoteValues: string[]): string[] {
  const matched = reconcileBlockIds(remoteIds, remoteValues, localValues, () => crypto.randomUUID()).ids;
  // Blocks of an equally long list may be matched by position alone, so compare the text.
  return localIds.map((id, i) =>
    remoteIds.includes(id) || remoteValues[remoteIds.indexOf(matched[i])] !== localValues[i] ? id : matched[i]);
}

// Preserve keystrokes made while the first sync response was in flight.
// Match the join-time blocks to the incoming IDs, then replay only local changes.
// `origins` says which join-time block each current one is, when that is known.
export function replayJoinEdits(session: CollabSession, baseline: { title: string; blocksSnapshot: string[] },
  current: { title: string; blocksSnapshot: string[] }, origins?: BlockOrigins): void {
  const localBlocks = current.blocksSnapshot;
  if (baseline.title === current.title && baseline.blocksSnapshot === localBlocks) return;
  const ids = session.order.toArray();
  const remote = ids.map(id => session.blockContents.get(id) ?? "");
  const makeId = () => crypto.randomUUID();
  session.transact(() => {
    if (baseline.title !== current.title && session.meta.get("title") !== current.title) session.meta.set("title", current.title);
    if (baseline.blocksSnapshot === localBlocks || (remote.length === localBlocks.length &&
        remote.every((value, i) => value === localBlocks[i]))) return;
    const baseIds = reconcileBlockIds(ids, remote, baseline.blocksSnapshot, makeId).ids;
    const edits = reconcileBlockIds(baseIds, baseline.blocksSnapshot, localBlocks, makeId, origins);
    const order = [...ids];
    const place = (id: string) => {
      const next = edits.ids.slice(edits.ids.indexOf(id) + 1).find(other => order.includes(other));
      const index = next === undefined ? order.length : order.indexOf(next);
      session.order.insert(index, [id]);
      order.splice(index, 0, id);
    };
    for (const id of edits.removedIds) {
      const index = order.indexOf(id);
      if (index < 0) continue;
      order.splice(index, 1);
      session.order.delete(index);
      session.blockContents.delete(id);
    }
    // Moved blocks: taken out together, then put back where they are now.
    const moved = edits.orderOps.flatMap(op => op.type === "insert" ? op.ids : []).filter(id => order.includes(id));
    for (const id of moved) {
      const index = order.indexOf(id);
      order.splice(index, 1);
      session.order.delete(index);
    }
    moved.reverse().forEach(place);
    for (const { id, value } of edits.contentWrites) {
      if (!order.includes(id)) place(id);
      session.blockContents.set(id, value);
    }
  });
}

/** Two peers moving the same block at once each insert its id again. Every peer
 * keeps the first of them, so all end up with the same order. */
export function dropRepeatedIds(session: CollabSession): void {
  const order = session.order.toArray();
  if (new Set(order).size === order.length) return;
  session.transact(() => {
    for (let i = order.length - 1; i >= 0; i--) if (order.indexOf(order[i]) < i) session.order.delete(i);
  });
}

export type BlockIdPlan = { next: string[]; base: string[]; diff: BlockReconciliation };

/** The id changes for a new block list, computed once so the ids used to key
 * rows while rendering are the same ones written to the shared document
 * afterwards. Ids assigned only after rendering remounted the block that had
 * just taken the caret and sent the caret to its end. */
export function planBlockIds(
  cached: BlockIdPlan | null,
  ids: string[],
  values: string[],
  next: string[],
  makeId: () => string,
): BlockIdPlan {
  if (cached && cached.next === next && cached.base === ids) return cached;
  return { next, base: ids, diff: reconcileBlockIds(ids, values, next, makeId, originsSince(values, next)) };
}

export type RoomSource = "folder" | null;

interface UseCollabParams {
  noteId: string;
  folderRoomId: string | null;
  title: string;
  blocksSnapshot: string[];
  setTitle(value: string): void;
  setContent(value: string): void;
  setBlocksSnapshot(blocks: string[]): void;
  activeBlockIndex: number | null;
  setActiveBlockIndex(index: number | null): void;
  /** A peer's change is about to be shown. `follow` maps the index of a block
   * to its new one, or to null when the peer removed it. */
  onRemoteBlocks?(follow: (index: number) => number | null): void;
}

export function useCollab(params: UseCollabParams) {
  const { noteId, folderRoomId, blocksSnapshot, title, activeBlockIndex } = params;
  const [status, setStatus] = useState<CollabStatus>("idle");
  const [peers, setPeers] = useState<PeerInfo[]>([]);
  const [user, setUser] = useState<CollabUser>(loadOrCreateUser);
  const [initialIds] = useState<string[]>(() => blocksSnapshot.map(() => crypto.randomUUID()));
  const ids = useRef(initialIds);
  const values = useRef(blocksSnapshot);
  const plan = useRef<BlockIdPlan | null>(null);
  if (values.current !== blocksSnapshot) {
    plan.current = planBlockIds(plan.current, ids.current, values.current, blocksSnapshot, () => crypto.randomUUID());
  }
  const blockIds = values.current === blocksSnapshot ? ids.current : plan.current!.diff.ids;
  const latest = useRef(params);
  latest.current = params;
  const current = useRef<CollabSession | null>(null);
  /** The note and room `current` belongs to. */
  const currentKey = useRef<string | null>(null);
  const writing = useRef(false);
  const anchors = useRef(new Set<BlockAnchor>());
  const applied = useRef<{ blocks: string[]; title: string } | null>(null);
  function hasLivePeers() {
    return !!folderRoomId && folderSync.livePeers(folderRoomId).length > 0;
  }
  const online = hasLivePeers();
  const joined = folderRoomId && folderSync.status(folderRoomId) === "connected";

  const sessionKey = JSON.stringify([folderRoomId, noteId]);

  /** Tells peers which block is open here. Before the first sync its id is
   * known to this side only, so just the index is sent. */
  function announceActiveBlock(session: CollabSession, index: number | null, blockIds: string[]) {
    session.setLocalActiveBlock(index, index !== null && session.order.length ? blockIds[index] : undefined);
  }

  useEffect(() => {
    folderSync.prioritize(folderRoomId);
    setPeers([]);
    if (!folderRoomId || !online || !joined) {
      setStatus(folderRoomId ? folderSync.status(folderRoomId) ?? "idle" : "idle");
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    let baseline: UseCollabParams | null = latest.current;
    const baselineIds = ids.current;
    const session = new CollabSession(user, {
      onStatusChange: setStatus,
      onPeersChange: setPeers,
      onDocChange: () => {
        // Our own write came from the screen; it has nothing to bring back.
        if (writing.current) return;
        const p = latest.current;
        if (current.current !== session || p.noteId !== noteId || p.folderRoomId !== folderRoomId || !session.order.length) return;
        dropRepeatedIds(session);
        const joining = baseline !== null;
        if (baseline) {
          const before = baseline;
          baseline = null;
          replayJoinEdits(session, before, p, ids.current.map(id => {
            const index = baselineIds.indexOf(id);
            return index < 0 ? null : index;
          }));
        }
        const nextIds = session.order.toArray();
        if (nextIds.some(id => typeof id !== "string") || new Set(nextIds).size !== nextIds.length) return;
        const remote = nextIds.map(id => session.blockContents.get(id) ?? "");
        if (remote.some(value => typeof value !== "string")) return;
        const localIds = joining ? adoptJoinIds(ids.current, p.blocksSnapshot, nextIds, remote) : ids.current;
        const blocks = preserveActiveEdit(remote, nextIds, p.activeBlockIndex, localIds, p.blocksSnapshot, values.current);
        const active = followBlock(p.activeBlockIndex, localIds, nextIds);
        const nextTitle = session.meta.get("title") ?? "";
        if (typeof nextTitle !== "string") return;
        if (joining) {
          const adopted = new Map(ids.current.map((id, i) => [id, localIds[i]]));
          for (const anchor of anchors.current) anchor.ids = anchor.ids.map(id => adopted.get(id) ?? id);
        }
        ids.current = nextIds;
        values.current = blocks;
        applied.current = { blocks, title: nextTitle };
        // Another update may come before the next render: it starts from this one.
        latest.current = { ...p, blocksSnapshot: blocks, title: nextTitle, activeBlockIndex: active };
        p.setBlocksSnapshot(blocks);
        p.setContent(joinBlocks(blocks));
        p.setTitle(nextTitle);
        if (active !== p.activeBlockIndex) p.setActiveBlockIndex(active);
        p.onRemoteBlocks?.((index) => followBlock(index, localIds, nextIds));
      },
    }, { ensure: async () => folderSync.documentNode(noteId), currentId: currentNodeId });
    current.current = session;
    currentKey.current = sessionKey;
    void session.join(folderRoomId).then(() => {
      if (current.current !== session) return;
      // Joining starts with no block open, but one may have been all along.
      announceActiveBlock(session, latest.current.activeBlockIndex, ids.current);
      // Prefer an existing live document. Simultaneous first openers elect
      // one seed among the awareness clients editing this particular note.
      const seedOrRequest = () => {
        if (current.current !== session || session.order.length) return;
        if (Math.min(...session.awareness.getStates().keys()) === session.localClientId) {
          session.seed(noteId, latest.current.title, latest.current.blocksSnapshot);
        } else {
          session.requestDocument();
          timer = setTimeout(seedOrRequest, 1500);
        }
      };
      session.requestDocument();
      timer = setTimeout(seedOrRequest, SEED_FALLBACK_DELAY_MS);
    }).catch(() => {});
    return () => {
      clearTimeout(timer);
      current.current = null;
      currentKey.current = null;
      session.destroy();
      applied.current = null;
    };
  }, [folderRoomId, noteId, online, joined]);

  // Before the effect below, so that peers hear of a move into a new block no
  // later than of the block itself: they remove empty blocks nobody is in.
  useLayoutEffect(() => {
    if (current.current && currentKey.current === sessionKey) {
      announceActiveBlock(current.current, activeBlockIndex, blockIds);
    }
  }, [activeBlockIndex, blockIds]);

  // A layout effect, so that every render is in the document before the next
  // key or message is handled. A plain effect waits for a paint, or for the
  // next render: it then wrote text that was one key old, and that text came
  // back through onDocChange over the newer key.
  useLayoutEffect(() => {
    if (applied.current?.blocks === blocksSnapshot && applied.current.title === title) return;
    const { diff } = planBlockIds(plan.current, ids.current, values.current, blocksSnapshot, () => crypto.randomUUID());
    plan.current = null;
    ids.current = diff.ids;
    values.current = blocksSnapshot;
    forgetOrigins(blocksSnapshot);
    const session = current.current;
    // Right after a switch, the session of the previous note is still there:
    // it is closed by the effect above, which runs later than this one.
    if (!session?.order.length || currentKey.current !== sessionKey) return;
    writing.current = true;
    try { session.transact(() => {
      diff.removedIds.forEach(id => session.blockContents.delete(id));
      diff.contentWrites.forEach(({ id, value }) => session.blockContents.set(id, value));
      for (const op of diff.orderOps) {
        if (op.type === "delete") session.order.delete(op.index, op.count);
        else session.order.insert(op.index, op.ids);
      }
      session.meta.set("title", title);
    }); } finally { writing.current = false; }
  }, [blocksSnapshot, title]);

  // Ids can carry over to the blocks of the next note, so its anchors end here.
  useLayoutEffect(() => () => {
    for (const anchor of anchors.current) anchor.ids = [];
    anchors.current.clear();
  }, [noteId]);

  /** Remembers the block at `index` until it is released. Its id alone would
   * not do: joining a shared document gives the blocks other ids. */
  function anchorBlock(index: number): BlockAnchor {
    const anchor = { ids: blockIds.slice(0, index + 1) };
    anchors.current.add(anchor);
    return anchor;
  }
  function releaseAnchor(anchor: BlockAnchor) {
    anchors.current.delete(anchor);
  }

  /** Whether a peer has the block at `index` on this screen open. */
  function isPeerEditing(index: number): boolean {
    return currentKey.current === sessionKey && !!current.current?.isPeerEditing(blockIds, index);
  }
  function updateUser(next: CollabUser) {
    const value = { name: clampUserName(next.name), color: normalizeColor(next.color) };
    setUser(value);
    try { setRevisedItem(USER_KEY, JSON.stringify(value)); } catch { /* Session-only identity. */ }
    current.current?.setUser(value);
  }
  return { status, peers, blockIds, anchorBlock, releaseAnchor, isPeerEditing, hasLivePeers, user, updateUser };
}
