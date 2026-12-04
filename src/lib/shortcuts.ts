// Mod represents Command on Apple keyboards and Control elsewhere.
export function formatShortcut(
  combo: string,
  platform = globalThis.navigator?.userAgent || globalThis.navigator?.platform || "",
): string {
  const apple = /Mac|iPhone|iPad|iPod/i.test(platform);
  return combo.split("+").map((key) => {
    if (key === "Mod") return apple ? "⌘" : "Ctrl";
    if (key === "Alt" && apple) return "⌥";
    if (key === "Shift" && apple) return "⇧";
    return key;
  }).join(apple ? "" : "+");
}
