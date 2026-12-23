# Stopping folder sharing

A shared parent lists its immediate children. Each child has its own room for syncing notes and its own vault checkpoint.

Choosing **Stop sharing** gives a folder a new room ID, along with every folder inside it that is not shared on its own. Its notes stay with it. A folder inside another shared folder also moves out, next to the outermost shared one, because it would otherwise stay shared. Dragging a folder out of a shared folder gives it new room IDs in the same way. The former parent's live room and vault publish a removal for the child reference. People who knew the old child room can keep their old copy. The new room ID stays private.

You can change the backup provider, stop sharing, or delete a folder after the app checks its backup and restores any saved notes. If notes are being migrated from a personal backup, these actions wait until the folder backup contains those notes. A folder with its vault set to Off can use these actions offline once migration is complete.

When you stop sharing, this device leaves the old room immediately. The new folder vault inherits the previous vault mode and provider and starts saving. Until the provider acknowledges the first checkpoint, the personal backup still points to the old room. Edits you make during this interval are stored on this device. A fresh device restoring during the interval opens the old room’s latest checkpoint, which can include changes former participants made after you stopped sharing.

Once the provider acknowledges the replacement checkpoint, the personal index can publish the new room ID. After the personal index saves that change, this device can remove its old checkpoint. This device also rejects invites and pasted IDs for the revoked room.

Moving a note keeps its previous body, history and attachments in the source backup until the destination saves the note. This also applies when deleting a folder moves its notes to Unfiled. If you change a folder’s backup provider, the personal index keeps pointing to the last working provider until the new one saves the folder.

The `mistl` setting on an invite tells your device where to look for a backup. Your personal index remembers that hint for your other devices. Peers exchange settings authored by the folder creator or by someone explicitly changing the vault settings. An authored setting takes precedence over an invite hint. Across your devices, a hint that successfully restored a checkpoint takes priority. Among equally verified hints, the newer one wins.

## Sharing a single page

Rooms belong to folders, so sharing one page puts it in a folder of its own and shares that folder. This device lists it as the page itself. Participants see a folder containing the page. Stopping moves the page back and removes the folder.

Anyone with the link can edit. The sync protocol has no way to tell a reader from a writer, so the app does not offer view-only sharing.
