const DEVICE_ID_KEY = "tc-note:node-id";
let deviceId: string | null = null;

/**
 * This browser's permanent id. Daily and weekly note ids contain it and the vault records it, so neither
 * the key nor the value may change. It was also the network node id before the move to mistseed, hence the
 * key's name. On the network use currentNodeId() of ./mistNode, which differs in every tab.
 */
export function currentDeviceId(): string {
  if (!deviceId) {
    deviceId = localStorage.getItem(DEVICE_ID_KEY) || crypto.randomUUID();
    localStorage.setItem(DEVICE_ID_KEY, deviceId);
  }
  return deviceId;
}
