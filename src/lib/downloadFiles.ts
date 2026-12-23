import type { FileTreeNode, FolderNode } from "./fileTree";
import { loadNote } from "./mistlib";
import { readFileBytes } from "./noteFiles";

export type ZipEntry =
  | { name: string; data: Uint8Array<ArrayBuffer>; children?: never }
  | { name: string; children: readonly ZipEntry[]; data?: never };

const encoder = new TextEncoder();
const UTF8 = 1 << 11;
const ZIP32_MAX = 0xffffffff;

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let crc = index;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  return crc;
});

function crc32(bytes: Uint8Array): number {
  let crc = ZIP32_MAX;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff];
  return (crc ^ ZIP32_MAX) >>> 0;
}

export function safeDownloadName(name: string): string {
  const safe = name.replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, "_").replace(/[. ]+$/, "");
  if (!safe) return "_";
  return /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(safe) ? `_${safe}` : safe;
}

export function createStoreZip(entries: readonly ZipEntry[]): Uint8Array<ArrayBuffer> {
  const records: { path: Uint8Array; data: Uint8Array; crc: number; directory: boolean; offset: number }[] = [];
  let localSize = 0;
  let centralSize = 0;
  const noData = new Uint8Array(0);

  function addEntries(siblings: readonly ZipEntry[], parent: string) {
    const used = new Set<string>();
    for (const { name, children, data = noData } of siblings) {
      const safe = safeDownloadName(name);
      const dot = children ? -1 : safe.lastIndexOf(".");
      const stem = dot > 0 ? safe.slice(0, dot) : safe;
      const extension = dot > 0 ? safe.slice(dot) : "";
      let unique = safe;
      for (let count = 2; used.has(unique.toLowerCase()); count++) unique = `${stem} (${count})${extension}`;
      used.add(unique.toLowerCase());
      const fullName = parent + unique + (children ? "/" : "");
      const path = encoder.encode(fullName);
      if (path.length > 0xffff || data.length >= ZIP32_MAX || records.length >= 0xfffe) {
        throw new RangeError("ZIP32 entry limit exceeded");
      }
      records.push({ path, data, crc: crc32(data), directory: children !== undefined, offset: localSize });
      localSize += 30 + path.length + data.length;
      centralSize += 46 + path.length;
      if (localSize + centralSize + 22 >= ZIP32_MAX) throw new RangeError("ZIP32 size limit exceeded");
      if (children) addEntries(children, fullName);
    }
  }
  addEntries(entries, "");

  const result = new Uint8Array(localSize + centralSize + 22);
  const view = new DataView(result.buffer);
  const u16 = (at: number, value: number) => view.setUint16(at, value, true);
  const u32 = (at: number, value: number) => view.setUint32(at, value, true);
  function writeFields(at: number, record: (typeof records)[number]) {
    u16(at, 20);
    u16(at + 2, UTF8);
    // ZIP requires a valid DOS date even when an entry has no timestamp.
    u16(at + 8, 33);
    u32(at + 10, record.crc);
    u32(at + 14, record.data.length);
    u32(at + 18, record.data.length);
    u16(at + 22, record.path.length);
  }

  let central = localSize;
  for (const record of records) {
    const { offset, path, data, directory } = record;
    u32(offset, 0x04034b50);
    writeFields(offset + 4, record);
    result.set(path, offset + 30);
    result.set(data, offset + 30 + path.length);

    u32(central, 0x02014b50);
    u16(central + 4, 20);
    writeFields(central + 6, record);
    u32(central + 38, directory ? 0x10 : 0);
    u32(central + 42, offset);
    result.set(path, central + 46);
    central += 46 + path.length;
  }
  u32(central, 0x06054b50);
  u16(central + 8, records.length);
  u16(central + 10, records.length);
  u32(central + 12, centralSize);
  u32(central + 16, localSize);
  return result;
}

function saveDownload(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = safeDownloadName(name);
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    // Some browsers start reading the URL after dispatching the click.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export async function downloadFiles(
  nodes: readonly FileTreeNode[],
  childrenOf: (folder: FolderNode) => readonly FileTreeNode[],
  options: { archiveName: string; untitled: string; forceZip: boolean },
): Promise<void> {
  async function readEntry(node: FileTreeNode): Promise<ZipEntry> {
    if (node.kind === "folder") return { name: node.name, children: await readEntries(childrenOf(node)) };
    if (node.kind === "file") return { name: node.name, data: await readFileBytes(node.file.id) };
    return { name: `${node.name || options.untitled}.md`, data: encoder.encode(await loadNote(node.note.id)) };
  }

  async function readEntries(entries: readonly FileTreeNode[]): Promise<ZipEntry[]> {
    const result: ZipEntry[] = [];
    for (const entry of entries) result.push(await readEntry(entry));
    return result;
  }

  const entries = await readEntries(nodes);
  const [first] = entries;
  if (!options.forceZip && entries.length === 1 && first.data) {
    const node = nodes[0];
    const type = node.kind === "file" ? node.file.type : "text/markdown;charset=utf-8";
    saveDownload(first.name, new Blob([first.data], { type }));
    return;
  }
  saveDownload(`${options.archiveName}.zip`, new Blob([createStoreZip(entries)], { type: "application/zip" }));
}
