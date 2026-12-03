import { describe, expect, it, vi } from "vitest";
import type { ScopeVault } from "@tik-choco/mistvault";
import { ScopeVaultPanel } from "@tik-choco/mistvault/preact";
import { FolderDeleteButton, FolderVaultPanel, StopSharingButton } from "../FolderActions";
import { useFolderVault } from "../../hooks/useFolderVault";
import { translate } from "../../lib/i18n";
import type { TranslationKey } from "../../lib/i18n";

vi.mock("../../hooks/useAppSettings", () => ({ useT: () => (key: TranslationKey) => translate("en", key) }));
vi.mock("../../hooks/useFolderVault", () => ({ useFolderVault: vi.fn() }));

describe("folder actions", () => {
  it("locks provider settings with the restore reason and keeps manual restore available", () => {
    const vault = { getView: () => ({ mode: "custom", room: "backup", status: "noProvider" }), restoreNow: vi.fn() } as unknown as ScopeVault;
    const props = { vault, locale: "en", onCopyRoom: vi.fn(), copied: false };
    const pending = FolderVaultPanel({ ...props, waitingForRestore: true });
    const [, , actions, mode, room, hint] = pending.props.children;
    const reason = translate("en", "folderShare.waitForRestore");
    expect(mode.props.children[1].props).toMatchObject({ disabled: true, title: reason });
    const [roomLabel] = room.props.children[0].props.children;
    expect(roomLabel.props.children[1].props.readOnly).toBe(true);
    expect(hint.props.children).toBe(reason);
    const restore = actions.props.children[1];
    expect(restore.props.disabled).toBe(false);
    restore.props.onClick();
    expect(vault.restoreNow).toHaveBeenCalledOnce();
    expect(FolderVaultPanel({ ...props, waitingForRestore: false }).type).toBe(ScopeVaultPanel);
  });

  it.each([true, false])("sets both disabled buttons and their reasons when waiting is %s", waitingForRestore => {
    vi.mocked(useFolderVault).mockReturnValue({ waitingForRestore, vault: undefined });
    const remove = FolderDeleteButton({ folder: { id: "f", name: "Work", parentId: null, roomId: "room" }, onDelete: vi.fn() });
    const stop = StopSharingButton({ waitingForRestore, onStop: vi.fn() });
    const reason = translate("en", "folderShare.waitForRestore");
    expect(remove.props.disabled).toBe(waitingForRestore);
    expect(remove.props["aria-description"]).toBe(waitingForRestore ? reason : undefined);
    const [button, hint] = stop.props.children;
    expect(button.props.disabled).toBe(waitingForRestore);
    expect(hint?.props.children).toBe(waitingForRestore ? reason : undefined);
  });
});
