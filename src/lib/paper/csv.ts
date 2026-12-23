export function decodeTable(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("shift_jis").decode(bytes);
  }
}

export function parseTable(text: string, delimiter: "," | "\t", limit = Infinity) {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let touched = false;
  let count = 0;

  function endField() {
    row.push(field);
    field = "";
  }

  function endRow() {
    endField();
    if (count++ < limit) rows.push(row);
    row = [];
    touched = false;
  }

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    touched = true;
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = false;
    } else if (char === '"' && !field) {
      quoted = true;
    } else if (char === delimiter) {
      endField();
    } else if (char === "\r" || char === "\n") {
      if (char === "\r" && text[i + 1] === "\n") i++;
      endRow();
    } else {
      field += char;
    }
  }
  if (touched) endRow();
  return { rows, count };
}
