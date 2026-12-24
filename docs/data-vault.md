# What the personal vault saves

The vault controls in Settings run two encrypted checkpoints with the same code, mode and provider room.

| Vault app | Schema | Contents |
| --- | --- | --- |
| `tc-note` | `tc-note/vault/2` | Notes, history, folders, theme and language. Notes in folders live in the folder vaults; see [folder-sharing.md](folder-sharing.md). |
| `tc-note-data` | `tc-note/data/1` | Files placed in the tree, reviews, understanding trees, note icons, shared-page folders, template settings, the date display option, the review rubric and the collaboration name. |

They are separate because older versions reject a note checkpoint with unknown fields, and because each save checks every attachment with the provider. Editing a note does not check the files.

- File contents are attachments named by SHA-256, so a save skips reading those the provider already holds. A missing or changed one is read and uploaded again. Files over 24 MiB are split, since an attachment is limited to just under 32 MiB.
- Note bodies live in OPFS and the note list in localStorage, so a browser can lose the bodies alone. A restore then takes each missing body from the checkpoint, provided the checkpoint holds the same or a later revision. Otherwise both restoring and saving stop, because saving would drop the note from the backup.
- For files, trees and settings the latest edit wins. Reviews are combined version by version.
- Deleting a file also removes its reviews and tree from the checkpoint. Deletions are remembered for 90 days.
- Files and reviews stay in the personal vault even when they belong to a shared folder. Members of the folder do not receive them.

Not saved: window layout, open tabs, sidebar width, expanded folders, the last page of each PDF, the device ID and import history, which belong to one device. AI connection settings are left out because other apps share them and they contain API keys.
