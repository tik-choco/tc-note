import { useEffect, useState } from "preact/hooks";
import { useT } from "../../hooks/useAppSettings";
import { readFileBytes } from "../../lib/noteFiles";
import { decodeTable, parseTable } from "../../lib/paper/csv";
import type { FileViewerProps } from "../FileViewer";

const MAX_ROWS = 1000;

export function TableView({ file, onError }: Pick<FileViewerProps, "file" | "onError">) {
  const t = useT();
  const [table, setTable] = useState<ReturnType<typeof parseTable>>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    void readFileBytes(file.id).then(bytes => {
      if (!active) return;
      const tsv = /\.tsv$/i.test(file.name) || file.type === "text/tab-separated-values";
      setTable(parseTable(decodeTable(bytes), tsv ? "\t" : ",", MAX_ROWS + 1));
    }).catch(() => {
      if (!active) return;
      setFailed(true);
      onError(t("pdf.openError"));
    });
    return () => { active = false; };
  }, [file.id, attempt]);

  if (failed) return <div class="file-viewer file-viewer-status" role="alert">
    <div>{t("pdf.openError")}{" "}
      <button type="button" onClick={() => { setFailed(false); setAttempt(value => value + 1); }}>{t("pdf.retry")}</button>
    </div>
  </div>;
  if (!table?.rows.length) return <div class="file-viewer file-viewer-status" role="status">
    {t(table ? "pdf.emptyTable" : "pdf.loading")}
  </div>;

  const [header, ...rows] = table.rows;
  return <div class="file-viewer">
    {table.count > MAX_ROWS + 1 && <div class="file-viewer-toolbar">
      {t("pdf.rows", { done: rows.length, total: table.count - 1 })}
    </div>}
    <div class="file-viewer-scroll" tabIndex={0} aria-label={file.name}>
      <table class="file-viewer-table">
        <thead><tr>{header.map((cell, i) => <th key={i} scope="col">{cell}</th>)}</tr></thead>
        <tbody>{rows.map((row, i) => <tr key={i}>{row.map((cell, j) =>
          <td key={j}>{cell}</td>)}</tr>)}</tbody>
      </table>
    </div>
  </div>;
}
