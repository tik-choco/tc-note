import { useEffect, useState } from "preact/hooks";
import { extractPages, paperText } from "../lib/paper/pdfText";

/** The text of a PDF with page markers; `text` is null until it is read. */
export function usePaperText(fileId: string | null): { text: string | null; failed: boolean } {
  const [result, setResult] = useState<{ fileId: string; text: string | null } | null>(null);
  useEffect(() => {
    if (!fileId) return;
    let current = true;
    extractPages(fileId).then(
      pages => { if (current) setResult({ fileId, text: paperText(pages) }); },
      () => { if (current) setResult({ fileId, text: null }); },
    );
    return () => { current = false; };
  }, [fileId]);
  if (!result || result.fileId !== fileId) return { text: null, failed: false };
  return { text: result.text, failed: result.text === null };
}
