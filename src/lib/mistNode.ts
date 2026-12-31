import type { MistNode } from "@tik-choco/mistlib-web";
import { createSharedNodeScope, type MistNodeLike } from "@tik-choco/mistai";
import { acquireRoom, configureNode, currentNodeId, ensureNode, subscribeRoom } from "@tik-choco/mistseed/node";

export { currentNodeId };
export type NodeEventHandler = (eventType: number, fromId: string, payload: unknown, roomId: string) => void;

// One id per tab, for the network only. Note ids use currentDeviceId() of ./deviceId instead.
configureNode({ app: "tc-note", nodeIdKey: "tc-note:wire-id" });

/** The page's one node, shared by storage and every room. */
export const ensureMistNode: () => Promise<MistNode> = ensureNode;

let node: MistNode | null = null;
let eventHandler: Parameters<MistNodeLike["onEvent"]>[0] | undefined;
const rooms = new Map<string, () => void>();

// mistseed owns the node and the room leases. mistai's scope stays on top because folder sync and the
// vault wait for joinRoom() to settle.
async function joinRoom(roomId: string): Promise<void> {
  node = await ensureNode();
  if (rooms.has(roomId)) return;
  const unsubscribe = subscribeRoom(roomId, (type, from, payload) => eventHandler?.(type, from, payload, roomId));
  let release = () => {};
  const leave = () => {
    if (rooms.get(roomId) === leave) rooms.delete(roomId);
    unsubscribe();
    release();
  };
  rooms.set(roomId, leave);
  try {
    const lease = acquireRoom(roomId);
    release = lease.release;
    await lease.ready;
  } catch (error) {
    leave();
    throw error;
  }
}

const scope = createSharedNodeScope(() => ({
  init: async () => { node = await ensureNode(); },
  onEvent: handler => { eventHandler = handler; },
  joinRoom,
  joinRoomAsync: joinRoom,
  leaveRoom: roomId => { if (roomId) rooms.get(roomId)?.(); },
  sendMessage: (toId, payload, delivery, roomId) => { node?.sendMessage(toId, payload, delivery, roomId); },
}));

/** Every handle is the page's one node, whatever id its caller keeps (mistai passes the stored device id). */
export const createSharedMistNode = (_nodeId: string): MistNodeLike => scope(currentNodeId());
