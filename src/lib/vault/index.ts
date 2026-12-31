import { createMistVaultTransport, createVault, loadAppState, saveAppState } from "@tik-choco/mistvault";
import { storage_add, storage_get } from "@tik-choco/mistlib-web";
import { currentDeviceId } from "../deviceId";
import { createSharedMistNode, currentNodeId, ensureMistNode } from "../mistNode";
import { createVaultAdapter } from "./adapter";
import { combineVaults } from "./combined";
import { createDataVaultAdapter } from "./dataAdapter";
import { INDEX_NOTES_KEY } from "./transfers";
import { createNoteScopeVaults } from "./scopes";

const storageAdd = async (name: string, bytes: Uint8Array): Promise<string> => {
  await ensureMistNode();
  return storage_add(name, bytes);
};

const storageGet = async (cid: string): Promise<Uint8Array> => {
  await ensureMistNode();
  return storage_get(cid);
};

const transportFor = () => createMistVaultTransport({
  createNode: () => createSharedMistNode(currentNodeId()),
  storageAdd,
  storageGet,
});

const noteVault = createVault({ adapter: createVaultAdapter(), transport: transportFor });
const dataAdapter = createDataVaultAdapter();
// Someone who turned the vault off for this app must not start uploading files.
const dataState = loadAppState(dataAdapter.app);
const { appEnabled } = noteVault.getView();
if (dataState.enabled !== appEnabled) saveAppState(dataAdapter.app, { ...dataState, enabled: appEnabled });
export const vault = combineVaults(noteVault, createVault({ adapter: dataAdapter, transport: transportFor }));
// Read an existing personal head once when upgrading a device with a cached watermark.
if (noteVault.getView().lastSeq && !localStorage.getItem(INDEX_NOTES_KEY)) void noteVault.restoreNow();

let folderVaults: ReturnType<typeof createNoteScopeVaults> | undefined;
const listeners = new Set<() => void>();
const notify = () => { for (const listener of listeners) listener(); };

export const getFolderVault = (room: string | null | undefined) => room ? folderVaults?.get(room) : undefined;
export const folderVaultRooms = () => folderVaults?.rooms() ?? [];
export const subscribeFolderVaults = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
export const prepareDeleteOldFolderHead = (room: string) => folderVaults?.prepareDeleteOldHead(room);

export function startFolderVaults(room: string | null, inviteSetting: unknown) {
  const scopes = createNoteScopeVaults({ nodeId: currentDeviceId(), transportFor });
  folderVaults = scopes;
  if (room) scopes.hint(room, inviteSetting);
  const unsubscribe = scopes.subscribe(notify);
  const stop = scopes.start();
  return () => {
    unsubscribe();
    stop();
    folderVaults = undefined;
    notify();
  };
}
