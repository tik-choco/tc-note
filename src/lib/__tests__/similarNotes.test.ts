import { describe, expect, it } from "vitest";
import type { NoteMeta } from "../mistlib";
import { normalizeSimilarText, rankSimilarNotes, similarCandidates } from "../similarNotes";

function document(id: string, content: string, title = "", updatedAt = 0) {
  return { id, content, title, updatedAt };
}

describe("similar notes", () => {
  it("normalizes Japanese full-width characters, case and common Markdown markers", () => {
    expect(normalizeSimilarText("# **研究計画**\n- [x] ＰｅｅｒＳｉｍ [資料](https://example.com) [[文書|別名]]"))
      .toBe("研究計画 peersim 資料 別名");
  });

  it("scores an identical body at 100 percent even when titles differ", () => {
    const source = document("source", "**研究計画と実験の結果**", "原本");
    const matches = rankSimilarNotes(source, [
      document("partial", "研究計画を確認する"),
      document("same", "研究計画と実験の結果", "引用"),
      document("unrelated", "旅行日記"),
    ]);
    expect(matches.map(match => match.note.id)).toEqual(["same", "partial"]);
    expect(matches[0].score).toBe(1);
    expect(matches[1].score).toBeGreaterThan(0.08);
    expect(matches[1].score).toBeLessThan(1);
  });

  it("gives rarer bigrams more weight than terms shared by the corpus", () => {
    const matches = rankSimilarNotes(document("source", "研究 実験"), [
      document("common", "研究 料理"), document("rare", "実験 料理"),
      document("other1", "研究 散歩"), document("other2", "研究 音楽"),
    ]);
    expect(matches[0].note.id).toBe("rare");
  });

  it("returns ten matches in recency order for tied scores and skips empty comparisons", () => {
    const notes = Array.from({ length: 12 }, (_, index) => document(String(index), "実験", "", index));
    const matches = rankSimilarNotes(document("source", "実験"), notes);
    expect(matches.map(match => match.note.updatedAt)).toEqual([11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
    expect(rankSimilarNotes(document("source", ""), [document("empty", "")])).toEqual([]);
    expect(rankSimilarNotes(document("source", "aa"), [document("weak", "aa bcdefghijklmnopqrstuvwxyz")])).toHaveLength(1);
    expect(rankSimilarNotes(document("source", "aa"), [document("too-weak", "aa " + "abcdefghijklmnopqrstuvwxy ".repeat(20))])).toEqual([]);
  });

  it("excludes the active note and templates, while other periodic notes can match", () => {
    const note = (id: string, folderId: string | null = null): NoteMeta =>
      ({ id, title: id, folderId, updatedAt: 0, favorite: false, cid: null, preview: "" });
    const folders = [{ id: "templates", parentId: null, name: "Templates" }];
    expect(similarCandidates([note("active"), note("template", "templates"), note("daily-self-2026-12-23")], folders, "active")
      .map(candidate => candidate.id)).toEqual(["daily-self-2026-12-23"]);
  });
});
