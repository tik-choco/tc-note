import type { Marked, Token, Tokens } from "marked";

const LONE_DASH_UNDERLINE = /\n {0,3}-[ \t]*\n*$/;

/** marked reads "- a\n  - " as a heading "a" underlined by one dash. In a
 * bullet list that dash is a nested item nobody has typed into yet, which is
 * also how the editor shows it, so turn the heading back into text and a list. */
export function restoreEmptyNestedBullet(token: Token): void {
  if (token.type !== "list_item" || !/^\s*[-*+]\s/.test(token.raw)) return;
  const [heading, next] = token.tokens ?? [];
  if (heading?.type !== "heading" || !LONE_DASH_UNDERLINE.test(heading.raw)) return;

  const text = heading.raw.replace(LONE_DASH_UNDERLINE, "");
  const raw = heading.raw.slice(text.length + 1);
  const item: Tokens.ListItem = { type: "list_item", raw, task: false, loose: false, text: "", tokens: [] };
  const restored: Token[] = [{ type: "text", raw: text, text, tokens: heading.tokens }];
  if (next?.type === "list" && !next.ordered) {
    next.items.unshift(item);
    next.raw = raw + next.raw;
  } else {
    restored.push({ type: "list", raw, ordered: false, start: "", loose: false, items: [item] });
  }
  token.tokens!.splice(0, 1, ...restored);
}

/** True when the markdown has a heading written as text underlined with
 * === or ---. Asks the parser, since an empty bullet, or dashes inside a code
 * fence, look the same to a pattern match. */
export function hasSetextHeading(md: Marked, text: string): boolean {
  let found = false;
  md.walkTokens(md.lexer(text), (token) => {
    restoreEmptyNestedBullet(token);
    if (token.type === "heading" && !/^ {0,3}#/.test(token.raw)) found = true;
  });
  return found;
}
