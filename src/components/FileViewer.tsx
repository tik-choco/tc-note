import { useEffect } from "preact/hooks";
import { useT } from "../hooks/useAppSettings";
import type { UseLlmNetResult } from "../hooks/useLlmNet";
import type { Language } from "../lib/appSettings";
import { fileKind, type NoteFile } from "../lib/noteFiles";
import { ImageView } from "./fileViewer/ImageView";
import { PdfView } from "./fileViewer/PdfView";
import { TableView } from "./fileViewer/TableView";
import "../styles/file-viewer.css";

export interface FileViewerHandle {
  locateQuote(quote: string, page: number | null): boolean;
  goToPage(page: number): void;
}

export interface FileViewerProps {
  file: NoteFile;
  net: UseLlmNetResult;
  language: Language;
  understanding: boolean;
  onToggleUnderstanding?(): void;
  onAsk(selection: string, page: number | null): void;
  onQuote(selection: string, page: number | null): void;
  onSaveMarkdown(title: string, markdown: string): void;
  onReady?(handle: FileViewerHandle | null): void;
  onError(text: string): void;
}

export function FileViewer(props: FileViewerProps) {
  const kind = fileKind(props.file);
  const key = JSON.stringify([props.file.id, props.file.cid]);

  // The key changes when the bytes arrive, which opens the file.
  if (!props.file.cid && props.file.parts?.length) return <RestoringFile />;
  if (kind === "pdf") return <PdfView key={key} {...props} />;
  if (kind === "image") return <ImageView key={key} file={props.file} onError={props.onError} />;
  if (kind === "table") return <TableView key={key} file={props.file} onError={props.onError} />;
  return <UnsupportedFile onError={props.onError} />;
}

function RestoringFile() {
  return <div class="file-viewer file-viewer-status" role="status">{useT()("pdf.restoring")}</div>;
}

function UnsupportedFile({ onError }: Pick<FileViewerProps, "onError">) {
  const message = useT()("pdf.unsupported");
  useEffect(() => { onError(message); }, [message]);
  return <div class="file-viewer file-viewer-status" role="alert">{message}</div>;
}
