import { describe, expect, it } from "vitest";
import { firstEmoji } from "../../components/IconPicker";
import { NOTE_ICONS } from "../noteIcons";

describe("custom note icons", () => {
  it("accepts the first whole emoji grapheme", () => {
    expect(firstEmoji("📝📚")).toBe("📝");
    expect(firstEmoji("👩🏽‍💻abc")).toBe("👩🏽‍💻");
    expect(firstEmoji("🇯🇵🇬🇧")).toBe("🇯🇵");
    expect(firstEmoji("3️⃣ note")).toBe("3️⃣");
    for (const icon of NOTE_ICONS) expect(firstEmoji(icon)).toBe(icon);
  });

  it("rejects text, emoji fragments and graphemes longer than 16 code units", () => {
    for (const value of ["", " note", "A📝", "3", "🏽", "🇯", "📝́", "👩🏽‍❤️‍💋‍👩🏾‍💻"]) {
      expect(firstEmoji(value)).toBeNull();
    }
  });
});
