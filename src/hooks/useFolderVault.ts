import { useEffect, useState } from "preact/hooks";
import { folderRestorePending } from "../lib/vault/folderLifecycle";
import { getFolderVault, subscribeFolderVaults } from "../lib/vault";

export function useFolderVault(room: string | null | undefined, active: boolean) {
  const [, refresh] = useState(0);
  const vault = getFolderVault(room);
  useEffect(() => {
    if (!active) return;
    const update = () => refresh(value => value + 1);
    const offManager = subscribeFolderVaults(update);
    const offVault = vault?.subscribe(update);
    update();
    return () => { offVault?.(); offManager(); };
  }, [room, vault, active]);
  return { vault, waitingForRestore: !vault || folderRestorePending(room) };
}
