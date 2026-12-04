import { afterEach, describe, expect, it, vi } from "vitest";
import type { ScopeVault } from "@tik-choco/mistvault";
import { ScopeVaultPanel } from "@tik-choco/mistvault/preact";
import { memoryStorage } from "@tik-choco/mistvault/testing";
import { FolderDeleteButton, FolderVaultPanel, StopSharingButton } from "../FolderActions";
import { useFolderVault } from "../../hooks/useFolderVault";
import type { Language } from "../../lib/appSettings";
import { translate } from "../../lib/i18n";
import type { TranslationKey } from "../../lib/i18n";
import { listFolders, setFolderRoom } from "../../lib/mistlib";

let language: Language = "en";
vi.mock("../../hooks/useAppSettings", () => ({ useT: () => (key: TranslationKey) => translate(language, key) }));
vi.mock("../../hooks/useFolderVault", () => ({ useFolderVault: vi.fn() }));

afterEach(() => {
  language = "en";
  vi.unstubAllGlobals();
});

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

  it.each([
    ["ja", ["新しい非公開のルーム", "最上位に移動", "すでに持っているコピーを保持できます", "今後の編集は以前のルームには共有されません"]],
    ["en", ["new private room", "move to the top level", "keep any copies they already have", "Future edits won’t be shared with the old room"]],
    ["zh-CN", ["新的私人房间", "移到顶层", "保留已有的副本", "今后的编辑不会共享到旧房间"]],
  ] as const)("explains and confirms stopping child folder sharing in %s", (locale, consequences) => {
    language = locale;
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    storage.setItem("tc-note:folders", JSON.stringify([
      { id: "parent", name: "Work", parentId: null, roomId: "parent-room", shared: true },
      { id: "child", name: "Reports", parentId: "parent", roomId: "child-room", shared: true },
    ]));
    const before = listFolders();
    const confirm = vi.fn<(message: string) => boolean>().mockReturnValueOnce(false).mockReturnValueOnce(true);
    vi.stubGlobal("window", { confirm });
    const onStop = vi.fn(() => setFolderRoom("child", null));
    const [button] = StopSharingButton({ waitingForRestore: false, onStop }).props.children;
    const click = { stopPropagation: vi.fn() };

    button.props.onClick(click);
    expect(confirm).toHaveBeenCalledOnce();
    for (const consequence of consequences) expect(confirm.mock.calls[0][0]).toContain(consequence);
    expect(onStop).not.toHaveBeenCalled();
    expect(listFolders()).toEqual(before);

    button.props.onClick(click);
    expect(onStop).toHaveBeenCalledOnce();
    const child = listFolders().find(folder => folder.id === "child");
    expect(child).toMatchObject({ parentId: null, shared: false });
    expect(child?.roomId).not.toBe("child-room");
  });
});
