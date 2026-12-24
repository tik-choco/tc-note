import { describe, expect, it, vi } from "vitest";

type TransportOptions = {
  createNode: () => unknown;
  storageAdd: (name: string, bytes: Uint8Array) => Promise<string>;
  storageGet: (cid: string) => Promise<Uint8Array>;
};

const mocks = vi.hoisted(() => ({
  options: [] as { adapter: unknown; transport: () => unknown }[],
  transportOptions: null as TransportOptions | null,
  adapter: {},
  dataAdapter: { app: "tc-note-data" },
  saveAppState: vi.fn(),
  currentNodeId: vi.fn(() => "shared-node"),
  createSharedMistNode: vi.fn(() => ({})),
  ensureMistNode: vi.fn(async () => ({})),
  storageAdd: vi.fn(async (_name: string, _bytes: Uint8Array) => "cid"),
  storageGet: vi.fn(async (_cid: string) => new Uint8Array([1, 2])),
}));

vi.mock("@tik-choco/mistvault", () => ({
  createVault: (options: (typeof mocks.options)[number]) => {
    mocks.options.push(options);
    return { getView: () => ({ lastSeq: 0, appEnabled: false }), subscribe: () => () => {} };
  },
  loadAppState: () => ({ enabled: true }),
  saveAppState: mocks.saveAppState,
  createMistVaultTransport: (options: TransportOptions) => { mocks.transportOptions = options; return options; },
}));
vi.mock("@tik-choco/mistlib-web", () => ({ storage_add: mocks.storageAdd, storage_get: mocks.storageGet }));
vi.mock("../mistNode", () => ({
  currentNodeId: mocks.currentNodeId, createSharedMistNode: mocks.createSharedMistNode, ensureMistNode: mocks.ensureMistNode,
}));
vi.mock("./adapter", () => ({ createVaultAdapter: () => mocks.adapter }));
vi.mock("./dataAdapter", () => ({ createDataVaultAdapter: () => mocks.dataAdapter }));

describe("vault connection", () => {
  it("creates fresh shared handles lazily and initializes storage before use", async () => {
    await import("./index");
    expect(mocks.options.map(options => options.adapter)).toEqual([mocks.adapter, mocks.dataAdapter]);
    // The vault was off for this app, so the data vault must not start on its own.
    expect(mocks.saveAppState).toHaveBeenCalledWith("tc-note-data", { enabled: false });
    expect(mocks.currentNodeId).not.toHaveBeenCalled();
    expect(mocks.createSharedMistNode).not.toHaveBeenCalled();
    expect(mocks.ensureMistNode).not.toHaveBeenCalled();

    mocks.options[0].transport();
    const transport = mocks.transportOptions!;
    expect(mocks.createSharedMistNode).not.toHaveBeenCalled();
    expect(transport.createNode()).not.toBe(transport.createNode());
    expect(mocks.createSharedMistNode).toHaveBeenCalledTimes(2);
    expect(mocks.createSharedMistNode).toHaveBeenNthCalledWith(1, "shared-node");
    expect(mocks.createSharedMistNode).toHaveBeenNthCalledWith(2, "shared-node");

    let ready!: (value: object) => void;
    mocks.ensureMistNode.mockImplementationOnce(() => new Promise((resolve) => { ready = resolve; }));
    const bytes = new Uint8Array([4]);
    const added = transport.storageAdd("checkpoint", bytes);
    expect(mocks.storageAdd).not.toHaveBeenCalled();
    ready({});
    await expect(added).resolves.toBe("cid");
    expect(mocks.storageAdd).toHaveBeenCalledWith("checkpoint", bytes);

    mocks.ensureMistNode.mockImplementationOnce(() => new Promise((resolve) => { ready = resolve; }));
    const fetched = transport.storageGet("cid");
    expect(mocks.storageGet).not.toHaveBeenCalled();
    ready({});
    await expect(fetched).resolves.toEqual(new Uint8Array([1, 2]));
    expect(mocks.storageGet).toHaveBeenCalledWith("cid");
  });
});
