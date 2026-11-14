import { createMistVaultTransport, createVault } from "@tik-choco/mistvault";
import { storage_add, storage_get } from "@tik-choco/mistlib-web";
import { createSharedMistNode, currentNodeId, ensureMistNode } from "../mistNode";
import { createVaultAdapter } from "./adapter";

const storageAdd = async (name: string, bytes: Uint8Array): Promise<string> => {
  await ensureMistNode();
  return storage_add(name, bytes);
};

const storageGet = async (cid: string): Promise<Uint8Array> => {
  await ensureMistNode();
  return storage_get(cid);
};

export const vault = createVault({
  adapter: createVaultAdapter(),
  transport: () => createMistVaultTransport({
    createNode: () => createSharedMistNode(currentNodeId()),
    storageAdd,
    storageGet,
  }),
});
