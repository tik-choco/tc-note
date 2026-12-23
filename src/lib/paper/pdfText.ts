// pdf.js access shared by the PDF viewer, review and understanding mode.
import type { PDFDocumentLoadingTask } from "pdfjs-dist";
import { getFile, readFileBytes } from "../noteFiles";

export interface PaperPage { page: number; text: string }

/** The caller must `destroy()` the returned task. */
export async function openPdf(bytes: Uint8Array<ArrayBuffer>): Promise<PDFDocumentLoadingTask> {
  const pdfjs = await import("pdfjs-dist");
  const { default: workerSrc } = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
  pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;
  const base = `${import.meta.env.BASE_URL}pdfjs/`;
  const task = pdfjs.getDocument({
    data: bytes, isEvalSupported: false, useSystemFonts: true, cMapPacked: true,
    cMapUrl: `${base}cmaps/`, standardFontDataUrl: `${base}standard_fonts/`, wasmUrl: `${base}wasm/`,
  });
  // Destroying a task before anyone awaits it is not an error worth reporting.
  task.promise.catch(() => {});
  return task;
}

const cache = new Map<string, Promise<PaperPage[]>>();

async function extract(bytes: Uint8Array<ArrayBuffer>): Promise<PaperPage[]> {
  const task = await openPdf(bytes);
  try {
    const doc = await task.promise;
    const pages: PaperPage[] = [];
    for (let page = 1; page <= doc.numPages; page++) {
      const proxy = await doc.getPage(page);
      const { items } = await proxy.getTextContent();
      pages.push({ page, text: items.map(item => ("str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "")).join("") });
      proxy.cleanup();
    }
    return pages;
  } finally {
    await task.destroy().catch(() => {});
  }
}

/** The text layer of every page. Remembered per file, since files never change. */
export function extractPages(fileId: string): Promise<PaperPage[]> {
  const cid = getFile(fileId)?.cid;
  if (!cid) return Promise.reject(new Error("FILE_MISSING"));
  let pages = cache.get(cid);
  if (!pages) {
    pages = readFileBytes(fileId).then(extract);
    cache.set(cid, pages);
    pages.catch(() => cache.delete(cid));
  }
  return pages;
}

export const MAX_PAPER_CHARS = 120_000;

/** Pages joined with the `[Page N]` markers the review and study prompts cite. */
export function paperText(pages: readonly PaperPage[]): string {
  return pages.map(({ page, text }) => `[Page ${page}]\n${text}`).join("\n").slice(0, MAX_PAPER_CHARS);
}
