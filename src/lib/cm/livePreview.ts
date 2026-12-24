import { Decoration, EditorView, ViewPlugin, WidgetType } from "@codemirror/view";
import type { DecorationSet, ViewUpdate } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import { RangeSet, StateField } from "@codemirror/state";
import type { EditorState, Range } from "@codemirror/state";

// Live preview: the markdown source stays the document, but the syntax markers
// (#, **, `, [](), >, list bullets) are always hidden and the text they wrap is
// styled inline — the markers never reappear, even on the line being edited, so
// the editing surface reads like the rendered note. The hidden marker ranges
// are also registered as atomic so the caret skips over them (you can't land
// between the hidden "#" and the heading text and accidentally type into it).

class BulletWidget extends WidgetType {
  eq(): boolean {
    return true;
  }
  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-lp-bullet";
    span.textContent = "•";
    return span;
  }
}

// Renders a task item's "[ ]"/"[x]" as a real checkbox. Clicks are toggled by
// the mousedown handler in the exported extension (which flips the source char).
class CheckboxWidget extends WidgetType {
  readonly checked: boolean;
  constructor(checked: boolean) {
    super();
    this.checked = checked;
  }
  eq(other: CheckboxWidget): boolean {
    return other.checked === this.checked;
  }
  toDOM(): HTMLElement {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "cm-lp-task";
    box.checked = this.checked;
    box.setAttribute("aria-label", "toggle task");
    return box;
  }
  ignoreEvent(): boolean {
    // Let the editor's mousedown handler see clicks on the box so it can toggle.
    return false;
  }
}

// Shows an image in place while its block is edited. Without it the URL is
// concealed, the picture disappears and everything below jumps up.
class ImageWidget extends WidgetType {
  readonly src: string;
  readonly alt: string;
  constructor(src: string, alt: string) {
    super();
    this.src = src;
    this.alt = alt;
  }
  eq(other: ImageWidget): boolean {
    return other.src === this.src && other.alt === this.alt;
  }
  toDOM(view: EditorView): HTMLElement {
    const img = document.createElement("img");
    img.className = "cm-lp-image";
    img.src = this.src;
    img.alt = this.alt;
    img.onload = () => view.requestMeasure();
    return img;
  }
}

// The space the rendered view leaves between two neighbouring elements. A
// block widget rather than line padding, so a <pre> background isn't stretched.
class GapWidget extends WidgetType {
  readonly em: number;
  readonly quote: boolean;
  constructor(em: number, quote: boolean) {
    super();
    this.em = em;
    this.quote = quote;
  }
  eq(other: GapWidget): boolean {
    return other.em === this.em && other.quote === this.quote;
  }
  toDOM(): HTMLElement {
    const gap = document.createElement("div");
    gap.className = this.quote ? "cm-lp-gap cm-lp-gap-quote" : "cm-lp-gap";
    gap.style.height = `calc(var(--lp-base) * ${this.em})`;
    return gap;
  }
}

// Vertical margins of markdown.css, in multiples of the body font size.
const HEADING_SCALE = [1.9, 1.5, 1.25, 1.1, 1, 1];
function margins(name: string, parent: string): [number, number] {
  const heading = /^ATXHeading([1-6])$/.exec(name);
  if (heading) {
    const scale = HEADING_SCALE[Number(heading[1]) - 1];
    return [0.7 * scale, 0.3 * scale];
  }
  if (name === "ListItem") return [0.2, 0.2];
  if (name === "Blockquote") return [0.5, 0.5];
  if (name === "FencedCode") return [0.5, 0.5];
  if (name === "Paragraph" && parent === "Blockquote") return [0.3, 0.3];
  return [0.4, 0.4];
}

function buildGaps(state: EditorState): DecorationSet {
  const gaps: Range<Decoration>[] = [];
  syntaxTree(state).iterate({
    enter: (node) => {
      // A tight list item's text has no element of its own, so nothing
      // inside an item is spaced; only siblings elsewhere are.
      if (node.name !== "Document" && node.name !== "Blockquote" && !/List$/.test(node.name)) return;
      let previous: string | null = null;
      for (let child = node.node.firstChild; child; child = child.nextSibling) {
        if (/Mark$/.test(child.name)) continue;
        if (previous) {
          const em = Math.max(margins(previous, node.name)[1], margins(child.name, node.name)[0]);
          const from = state.doc.lineAt(child.from).from;
          const quote = node.name === "Blockquote";
          gaps.push(Decoration.widget({ widget: new GapWidget(Number(em.toFixed(3)), quote), block: true, side: -1 }).range(from));
        }
        previous = child.name;
      }
    },
  });
  return Decoration.set(gaps, true);
}

// Block widgets have to come from a state field, not a view plugin.
const gapField = StateField.define<DecorationSet>({
  create: buildGaps,
  update: (value, tr) => (tr.docChanged || syntaxTree(tr.state) !== syntaxTree(tr.startState) ? buildGaps(tr.state) : value),
  provide: (field) => EditorView.decorations.from(field),
});

// Collapses a range to nothing (hides the marker).
const hide = Decoration.replace({});
// Replaces a "-"/"*"/"+" list marker with a real bullet glyph.
const bullet = Decoration.replace({ widget: new BulletWidget() });

// Container node -> class applied to its whole span (markers included; the
// markers are separately hidden, so only the visible text picks up the style).
const CONTENT_CLASS: Record<string, string> = {
  StrongEmphasis: "cm-lp-strong",
  Emphasis: "cm-lp-em",
  Strikethrough: "cm-lp-strike",
  InlineCode: "cm-lp-code",
  Link: "cm-lp-link",
};

type Built = { decorations: DecorationSet; atomic: RangeSet<Decoration> };

function buildDecorations(view: EditorView): Built {
  const decos: Range<Decoration>[] = [];
  // Hidden/replaced marker ranges, also fed to the atomic-ranges facet so the
  // caret treats each collapsed marker as a single skippable unit.
  const hidden: Range<Decoration>[] = [];
  const { state } = view;
  const { doc } = state;

  const conceal = (deco: Decoration, from: number, to: number) => {
    const r = deco.range(from, to);
    decos.push(r);
    hidden.push(r);
  };

  syntaxTree(state).iterate({
    enter: (node) => {
      const name = node.name;

      // Headings: style the whole line, hide the leading "#"s + their space.
      const heading = /^ATXHeading([1-6])$/.exec(name);
      if (heading) {
        const line = doc.lineAt(node.from);
        decos.push(Decoration.line({ class: `cm-lp-h${heading[1]}` }).range(line.from));
        return;
      }
      if (name === "HeaderMark") {
        let to = node.to;
        if (doc.sliceString(to, to + 1) === " ") to += 1;
        conceal(hide, node.from, to);
        return;
      }

      // Fenced code: the fence lines take the place of the <pre> box's top and
      // bottom padding, so the code itself sits where it does when rendered.
      if (name === "FencedCode") {
        const first = doc.lineAt(node.from).number;
        const last = doc.lineAt(node.to).number;
        const closed = last > first && /^\s*(```|~~~)/.test(doc.line(last).text);
        for (let n = first; n <= last; n += 1) {
          const edge = n === first ? " cm-lp-fence cm-lp-fence-open" : closed && n === last ? " cm-lp-fence cm-lp-fence-close" : "";
          decos.push(Decoration.line({ class: `cm-lp-pre${edge}` }).range(doc.line(n).from));
        }
        return;
      }
      if (name === "CodeMark" && node.node.parent?.name === "FencedCode") return;

      if (name === "Image") {
        const url = node.node.getChild("URL");
        if (url) {
          const alt = /^!\[([^\]]*)\]/.exec(doc.sliceString(node.from, node.to))?.[1] ?? "";
          conceal(Decoration.replace({ widget: new ImageWidget(doc.sliceString(url.from, url.to), alt) }), node.from, node.to);
          return false;
        }
      }

      if (name === "WikiLink") {
        const raw = doc.sliceString(node.from, node.to);
        const pipe = raw.indexOf("|");
        conceal(hide, node.from, node.from + (pipe < 0 ? 2 : pipe + 1));
        conceal(hide, node.to - 2, node.to);
        decos.push(Decoration.mark({ class: "cm-lp-link" }).range(node.from, node.to));
        return false;
      }
      if (name === "Escape") {
        conceal(hide, node.from, node.from + 1);
        return;
      }

      // Inline emphasis / code / strike / link: style the content span.
      const contentClass = CONTENT_CLASS[name];
      if (contentClass) {
        decos.push(Decoration.mark({ class: contentClass }).range(node.from, node.to));
        return;
      }
      // ...and hide their markers.
      if (name === "EmphasisMark" || name === "CodeMark" || name === "StrikethroughMark") {
        conceal(hide, node.from, node.to);
        return;
      }
      // Link scaffolding: "[", "]", "(", ")" and the URL itself.
      // A bare URL is its own visible text, so only hide one inside a link.
      if (name === "LinkMark" || (name === "URL" && /^(Link|Image)$/.test(node.node.parent?.name ?? ""))) {
        if (node.to > node.from) conceal(hide, node.from, node.to);
        return;
      }

      // Blockquote: border every line (lazy continuations included).
      if (name === "Blockquote") {
        const first = doc.lineAt(node.from).number;
        const last = doc.lineAt(node.to).number;
        for (let n = first; n <= last; n += 1) {
          const edge = `${n === first ? " cm-lp-quote-start" : ""}${n === last ? " cm-lp-quote-end" : ""}`;
          decos.push(Decoration.line({ class: `cm-lp-quote${edge}` }).range(doc.line(n).from));
        }
        return;
      }
      // ...and hide the ">".
      if (name === "QuoteMark") {
        let to = node.to;
        if (doc.sliceString(to, to + 1) === " ") to += 1;
        conceal(hide, node.from, to);
        return;
      }

      // List items are indented like the rendered <ul>/<ol>: the marker hangs
      // in a fixed-width column and the source indentation is hidden.
      if (name === "ListMark") {
        const text = doc.sliceString(node.from, node.to);
        const line = doc.lineAt(node.from);
        let depth = 0;
        for (let p = node.node.parent; p; p = p.parent) {
          if (p.name === "BulletList" || p.name === "OrderedList") depth += 1;
        }
        const isTask = /^\s*[-*+]\s+\[[ xX]\]/.test(line.text);
        let to = node.to;
        if (doc.sliceString(to, to + 1) === " ") to += 1;
        // Lists inside a quote keep their source layout.
        if (/^\s*$/.test(doc.sliceString(line.from, node.from))) {
          if (node.from > line.from) conceal(hide, line.from, node.from);
          decos.push(
            Decoration.line({
              class: isTask ? "cm-lp-li cm-lp-li-task" : "cm-lp-li",
              attributes: { style: `--lp-depth:${depth}` },
            }).range(line.from),
          );
        }
        if (isTask) {
          // The TaskMarker below stands in for the bullet as a checkbox.
          conceal(hide, node.from, to);
        } else if (text === "-" || text === "*" || text === "+") {
          conceal(bullet, node.from, to);
        } else {
          decos.push(Decoration.mark({ class: "cm-lp-num" }).range(node.from, to));
        }
        return;
      }

      // Task checkbox "[ ]" / "[x]" -> an interactive checkbox widget.
      if (name === "TaskMarker") {
        const checked = /[xX]/.test(doc.sliceString(node.from, node.to));
        conceal(Decoration.replace({ widget: new CheckboxWidget(checked) }), node.from, node.to);
        return;
      }
    },
  });

  return {
    decorations: Decoration.set(decos, true),
    atomic: RangeSet.of(hidden, true),
  };
}

const plugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    atomic: RangeSet<Decoration>;
    constructor(view: EditorView) {
      const built = buildDecorations(view);
      this.decorations = built.decorations;
      this.atomic = built.atomic;
    }
    update(update: ViewUpdate): void {
      // Decorations depend only on the document (not the cursor), so a plain
      // selection move doesn't rebuild them.
      if (update.docChanged || update.viewportChanged) {
        const built = buildDecorations(update.view);
        this.decorations = built.decorations;
        this.atomic = built.atomic;
      }
    }
  },
  { decorations: (v) => v.decorations },
);

export const livePreview = [
  gapField,
  plugin,
  EditorView.atomicRanges.of((view) => view.plugin(plugin)?.atomic ?? RangeSet.empty),
  // Toggle a task checkbox on click: flip the " "/"x" inside its "[ ]" marker.
  EditorView.domEventHandlers({
    mousedown: (event, view) => {
      const target = event.target as HTMLElement;
      if (!(target instanceof HTMLInputElement) || !target.classList.contains("cm-lp-task")) {
        return false;
      }
      const pos = view.posAtDOM(target);
      const marker = view.state.sliceDoc(pos, pos + 3);
      const m = /^\[([ xX])\]$/.exec(marker);
      if (!m) return false;
      const flipped = m[1] === " " ? "x" : " ";
      view.dispatch({ changes: { from: pos + 1, to: pos + 2, insert: flipped } });
      event.preventDefault();
      return true;
    },
  }),
];
