import { createFolderVaultAdapter } from "../adapter";
import { acknowledgeCheckpoint } from "../transfers";

/** Seed an accepted folder checkpoint for tests of subsequent index and merge operations. */
export async function acknowledgeFolder(room: string) {
  const checkpoint = await createFolderVaultAdapter(room).snapshot();
  acknowledgeCheckpoint(room, checkpoint, localStorage, { mode: "auto", room: "", rev: 1, by: "owner" });
}
