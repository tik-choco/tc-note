import { describe, expect, it } from "vitest";
import { formatShortcut } from "../shortcuts";

describe("formatShortcut", () => {
  it.each([
    ["Alt+N", "⌥N", "Alt+N"],
    ["Mod+K", "⌘K", "Ctrl+K"],
    ["Mod+A", "⌘A", "Ctrl+A"],
    ["Mod+C", "⌘C", "Ctrl+C"],
    ["Mod+X", "⌘X", "Ctrl+X"],
    ["Mod+O", "⌘O", "Ctrl+O"],
    ["Mod+Shift+F", "⌘⇧F", "Ctrl+Shift+F"],
    ["Delete", "Delete", "Delete"],
    ["Esc", "Esc", "Esc"],
  ])("formats %s for macOS, Windows, and Linux", (combo, mac, other) => {
    expect(formatShortcut(combo, "MacIntel")).toBe(mac);
    expect(formatShortcut(combo, "Win32")).toBe(other);
    expect(formatShortcut(combo, "Linux x86_64")).toBe(other);
  });
});
