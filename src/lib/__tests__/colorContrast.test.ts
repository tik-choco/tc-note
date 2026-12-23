import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Guards the theme tokens in index.css against WCAG AA text contrast
// regressions (axe "color-contrast"). Muted/secondary/placeholder text is
// used on every app surface — sidebar, status bar, editor, panels — so each
// text token must reach 4.5:1 against each surface token in both themes.

const css = readFileSync(new URL("../../index.css", import.meta.url), "utf8");

/** Extracts the `--name: #hex;` declarations from the first block that follows `selector`. */
function tokens(selector: string): Record<string, string> {
  const start = css.indexOf(selector);
  if (start < 0) throw new Error(`selector not found: ${selector}`);
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  const body = css.slice(open + 1, close);
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) out[m[1]] = m[2].toLowerCase();
  return out;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// Body/muted/placeholder text, plus the status colors that are also used
// as text (links, saved state, error messages).
const TEXT_TOKENS = ["text", "text-h", "text-subtle", "text-placeholder", "accent", "success", "danger"];
// Surfaces text is drawn on. --surface-3 is a hover/pressed fill, so it is
// checked too: muted labels stay on screen while a row is hovered.
const SURFACE_TOKENS = ["bg", "bg-alt", "surface", "surface-2", "surface-3", "surface-hover", "code-bg"];

const themes = {
  light: tokens(":root {"),
  dark: tokens(':root[data-theme="dark"] {'),
  "dark (system)": tokens(":root:not([data-theme]) {"),
};

describe("color contrast of theme tokens", () => {
  it("computes the WCAG ratio for known pairs", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#ffffff", "#ffffff")).toBeCloseTo(1, 5);
  });

  it("keeps the system dark theme in sync with the explicit dark theme", () => {
    expect(themes["dark (system)"]).toEqual(themes.dark);
  });

  for (const [name, t] of Object.entries(themes)) {
    describe(name, () => {
      it("--warn on --warn-bg is at least 4.5:1", () => {
        expect(contrastRatio(t.warn, t["warn-bg"])).toBeGreaterThanOrEqual(4.5);
      });

      for (const fg of TEXT_TOKENS) {
        for (const bg of SURFACE_TOKENS) {
          it(`--${fg} on --${bg} is at least 4.5:1`, () => {
            expect(t[fg], `--${fg}`).toBeDefined();
            expect(t[bg], `--${bg}`).toBeDefined();
            expect(contrastRatio(t[fg], t[bg])).toBeGreaterThanOrEqual(4.5);
          });
        }
      }

      for (const accent of ["accent", "accent-hover", "accent-active"]) {
        it(`--on-accent on --${accent} is at least 4.5:1`, () => {
          expect(contrastRatio(t["on-accent"], t[accent])).toBeGreaterThanOrEqual(4.5);
        });
      }
    });
  }
});
