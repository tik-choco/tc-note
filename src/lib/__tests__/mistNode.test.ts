import { describe, it, expect, beforeAll, vi } from "vitest";
import { DELIVERY_RELIABLE, EVENT_RAW } from "@tik-choco/mistai";

type FakeEventHandler = (eventType: number, fromId: string, payload: unknown, roomId: string) => void;

const { MockMistNode, instances } = vi.hoisted(() => {
  const instances: MockMistNodeType[] = [];

  class MockMistNode {
    nodeId: string;
    initialized = false;
    _onEvent: FakeEventHandler | null = null;

    constructor(nodeId: string) {
      this.nodeId = nodeId;
      instances.push(this);
    }

    async init(): Promise<void> {
      this.initialized = true;
    }

    onEvent(handler: FakeEventHandler): void {
      this._onEvent = handler;
    }

    joinRoom(_roomId: string): void {}
    async joinRoomAsync(roomId: string): Promise<void> { this.joinRoom(roomId); }

    // Mirrors the real wrapper: leaveRoom(roomId) drops just that room;
    // leaveRoom() with no argument fully decommissions the node.
    leaveRoom(roomId?: string): void {
      if (roomId) return;
      this.initialized = false;
    }

    sendMessage(): void {}
    setConfig(): void {}

    /** Test helper: simulates the wasm side firing an event for `roomId`. */
    fire(eventType: number, fromId: string, payload: unknown, roomId: string): void {
      this._onEvent?.(eventType, fromId, payload, roomId);
    }
  }
  type MockMistNodeType = InstanceType<typeof MockMistNode>;

  return { MockMistNode, instances };
});

vi.mock("@tik-choco/mistlib-web", () => ({ MistNode: MockMistNode }));

// mistseed keeps the tab's node id in sessionStorage.
function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
    clear: () => store.clear(),
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    },
  } as Storage;
}

beforeAll(() => {
  vi.stubGlobal("localStorage", createMemoryStorage());
  vi.stubGlobal("sessionStorage", createMemoryStorage());
});

describe("mistai node bridge", () => {
  it("initializes storage only once and preserves the event slot", async () => {
    const { ensureMistNode } = await import("../mistNode");
    const [a, b] = await Promise.all([ensureMistNode(), ensureMistNode()]);
    expect(a).toBe(b); expect(instances).toHaveLength(1);
    const handler = instances[0]._onEvent;
    await ensureMistNode(); expect(instances[0]._onEvent).toBe(handler);
  });
  it("shares collab, consumer and provider memberships without leaving another room or tearing down storage", async () => {
    const { createSharedMistNode, currentNodeId } = await import("../mistNode");
    const node = instances[0];
    const leave = vi.spyOn(node, "leaveRoom");
    const send = vi.spyOn(node, "sendMessage");
    const collab = createSharedMistNode(currentNodeId());
    const consumer = createSharedMistNode(currentNodeId());
    const provider = createSharedMistNode(currentNodeId());
    await Promise.all([collab.init(), consumer.init(), provider.init()]);
    await Promise.all([collab.joinRoom("shared-room"), consumer.joinRoom("shared-room"), provider.joinRoom("second-room")]);
    const events: string[] = [];
    consumer.onEvent((_type, from) => events.push(from));
    node.fire(EVENT_RAW, "second-peer", new Uint8Array(), "second-room");
    node.fire(EVENT_RAW, "shared-peer", new Uint8Array(), "shared-room");
    expect(events).toEqual(["shared-peer"]);
    collab.leaveRoom(); expect(leave).not.toHaveBeenCalled();
    const bytes = new Uint8Array([1]); provider.sendMessage(null, bytes, DELIVERY_RELIABLE);
    expect(send).toHaveBeenLastCalledWith(null, bytes, DELIVERY_RELIABLE, "second-room");
    consumer.leaveRoom(); expect(leave).toHaveBeenCalledWith("shared-room");
    provider.leaveRoom(); expect(leave).toHaveBeenCalledWith("second-room");
    expect(node.initialized).toBe(true); expect(instances).toHaveLength(1);
  });

  it("reports a failed join and can join the same room again", async () => {
    const { createSharedMistNode, currentNodeId } = await import("../mistNode");
    const node = instances[0];
    const join = vi.spyOn(node, "joinRoomAsync").mockRejectedValueOnce(new Error("no relay"));
    const handle = createSharedMistNode(currentNodeId());
    const events: string[] = [];
    handle.onEvent((_type, from) => events.push(from));
    await handle.init();
    await expect(handle.joinRoom("retry-room")).rejects.toThrow("no relay");
    await handle.joinRoom("retry-room");
    expect(join).toHaveBeenCalledTimes(2);
    node.fire(EVENT_RAW, "peer", new Uint8Array([1]), "retry-room");
    expect(events).toEqual(["peer"]);
    handle.leaveRoom();
    join.mockRestore();
  });

  it("keeps the app room active when a vault transport joins and leaves its own room", async () => {
    const { createMistVaultTransport } = await import("@tik-choco/mistvault");
    const { createSharedMistNode, currentNodeId } = await import("../mistNode");
    const node = instances[0];
    const leave = vi.spyOn(node, "leaveRoom");
    leave.mockClear();
    const app = createSharedMistNode(currentNodeId());
    const appEvents: string[] = [];
    app.onEvent((_type, from) => appEvents.push(from));
    await app.init();
    await app.joinRoom("app-room");

    const vaultEvents: string[] = [];
    const transport = createMistVaultTransport({
      createNode: () => createSharedMistNode(currentNodeId()),
      storageAdd: async () => "cid",
      storageGet: async () => new Uint8Array(),
    });
    transport.onMessage("vault-room", (from) => vaultEvents.push(from));
    await transport.join("vault-room");
    node.fire(EVENT_RAW, "app-peer", new Uint8Array([1]), "app-room");
    node.fire(EVENT_RAW, "vault-peer", new Uint8Array([2]), "vault-room");
    expect(appEvents).toEqual(["app-peer"]);
    expect(vaultEvents).toEqual(["vault-peer"]);
    expect(instances).toHaveLength(1);

    transport.leave("vault-room");
    expect(leave).toHaveBeenCalledWith("vault-room");
    expect(leave).not.toHaveBeenCalledWith("app-room");
    app.sendMessage(null, new Uint8Array([3]), DELIVERY_RELIABLE);
    expect(node.initialized).toBe(true);
    app.leaveRoom();
  });
});
