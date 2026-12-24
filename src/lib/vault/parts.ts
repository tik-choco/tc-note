import { storage_add, storage_get } from "@tik-choco/mistlib-web";
import { ensureMistNode } from "../mistNode";
import type { VaultState } from "./checkpoint";

const PREFIX = "tc-note-part:";
const INLINE_MIN = 16 * 1024;
const MAX_PART = 96 * 1024 * 1024;
const referencePattern = () => /tc-note-part:v1:([a-f0-9]{64}):([0-9]+)/g;
const dataPattern = () => /data:[^\s<>"'()]+/gi;
const keyFor = (id: string) => `tc-note:vault-part:${id.slice(2)}`;

export async function digest(bytes: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return `f:${Array.from(new Uint8Array(hash), (value) => value.toString(16).padStart(2, "0")).join("")}`;
}

function checkId(id: string): void {
  if (!/^f:[a-f0-9]{64}$/.test(id)) throw new Error("Invalid note part id");
}

export function references(markdown: string): { id: string; size: number }[] {
  return Array.from(markdown.matchAll(referencePattern()), (match) => {
    const size = Number(match[2]);
    if (!Number.isSafeInteger(size) || size < INLINE_MIN || size > MAX_PART) throw new Error("Invalid note part size");
    return { id: `f:${match[1]}`, size };
  });
}

export function listParts(state: VaultState): { id: string; size: number }[] {
  const parts = new Map<string, number>();
  for (const note of state.notes) {
    if (note.encoding !== "parts-v1") continue;
    for (const text of [note.markdown, ...note.history.map((version) => version.markdown)]) {
      for (const part of references(text)) {
        if (parts.has(part.id) && parts.get(part.id) !== part.size) throw new Error("Conflicting note part sizes");
        parts.set(part.id, part.size);
      }
    }
  }
  return Array.from(parts, ([id, size]) => ({ id, size })).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export function partCid(id: string): string | null {
  checkId(id);
  return localStorage.getItem(keyFor(id));
}

export async function readPart(id: string): Promise<Uint8Array | null> {
  checkId(id);
  const cid = localStorage.getItem(keyFor(id));
  if (!cid) return null;
  await ensureMistNode();
  const bytes = await storage_get(cid);
  if (bytes.byteLength > MAX_PART || await digest(bytes) !== id) throw new Error("Invalid note part content");
  return bytes;
}

export function dropPart(id: string): void {
  checkId(id);
  localStorage.removeItem(keyFor(id));
}

export async function writePart(id: string, bytes: Uint8Array): Promise<void> {
  checkId(id);
  if (bytes.byteLength > MAX_PART || await digest(bytes) !== id) throw new Error("Invalid note part content");
  await ensureMistNode();
  const cid = await storage_add(`${id.slice(2)}.attachment`, bytes);
  localStorage.setItem(keyFor(id), cid);
}

// Parts hold the exact URL bytes, preserving MIME parameters and URL encoding on restore.
export async function extractParts(markdown: string): Promise<string> {
  const escape = (text: string) => text.replaceAll(PREFIX, `${PREFIX}literal:`);
  const replacements = new Map<string, string>();
  const chunks: string[] = [];
  let offset = 0;
  for (const match of markdown.matchAll(dataPattern())) {
    const url = match[0];
    chunks.push(escape(markdown.slice(offset, match.index)));
    let replacement = replacements.get(url);
    if (replacement === undefined) {
      const bytes = new TextEncoder().encode(url);
      if (bytes.byteLength >= INLINE_MIN) {
        if (bytes.byteLength > MAX_PART) throw new Error("Note attachment is too large");
        const id = await digest(bytes);
        let available = false;
        try { available = (await readPart(id)) !== null; } catch { /* Rebuild an unavailable local part from the note. */ }
        if (!available) await writePart(id, bytes);
        replacement = `${PREFIX}v1:${id.slice(2)}:${bytes.byteLength}`;
      } else replacement = escape(url);
      replacements.set(url, replacement);
    }
    chunks.push(replacement);
    offset = match.index + url.length;
  }
  chunks.push(escape(markdown.slice(offset)));
  return chunks.join("");
}

export async function hydrateParts(markdown: string): Promise<string | null> {
  const values = new Map<string, string>();
  for (const part of references(markdown)) {
    if (values.has(part.id)) continue;
    let bytes: Uint8Array | null;
    try { bytes = await readPart(part.id); } catch { return null; }
    if (!bytes) return null;
    if (bytes.byteLength !== part.size) throw new Error("Invalid note part size");
    const url = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (!/^data:[^\s<>"'()]+$/i.test(url)) throw new Error("Invalid note attachment URL");
    values.set(part.id, url);
  }
  return markdown.replace(/tc-note-part:literal:|tc-note-part:v1:([a-f0-9]{64}):([0-9]+)/g,
    (_match, hash: string | undefined) => hash === undefined ? PREFIX : values.get(`f:${hash}`)!);
}
