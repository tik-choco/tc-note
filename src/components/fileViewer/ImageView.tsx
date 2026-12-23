import { useEffect, useState } from "preact/hooks";
import { useT } from "../../hooks/useAppSettings";
import { readFileBytes } from "../../lib/noteFiles";
import type { FileViewerProps } from "../FileViewer";

const imageTypes: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
  gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
};

export function ImageView({ file, onError }: Pick<FileViewerProps, "file" | "onError">) {
  const t = useT();
  const [url, setUrl] = useState("");
  const [failed, setFailed] = useState(false);
  const [fit, setFit] = useState(true);
  const [attempt, setAttempt] = useState(0);

  function fail() {
    setFailed(true);
    onError(t("pdf.openError"));
  }

  useEffect(() => {
    let active = true;
    let objectUrl: string | undefined;
    const extension = file.name.split(".").at(-1)?.toLowerCase() ?? "";
    void readFileBytes(file.id).then(bytes => {
      if (!active) return;
      const type = file.type.startsWith("image/") ? file.type : imageTypes[extension];
      objectUrl = URL.createObjectURL(new Blob([bytes], { type }));
      setUrl(objectUrl);
    }).catch(() => { if (active) fail(); });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [file.id, attempt]);

  return <div class="file-viewer">
    <div class="file-viewer-toolbar">
      {url && !failed && <button type="button" onClick={() => setFit(value => !value)}>
        {t(fit ? "pdf.actualSize" : "pdf.fitWidth")}
      </button>}
    </div>
    {failed ? <div class="file-viewer-status" role="alert">{t("pdf.openError")}{" "}
      <button type="button" onClick={() => { setFailed(false); setUrl(""); setAttempt(value => value + 1); }}>
        {t("pdf.retry")}
      </button>
    </div> : url ? <div class="file-viewer-scroll file-viewer-image-scroll">
      <img src={url} alt={file.name} class={fit ? "file-viewer-image-fit" : undefined} onError={fail} />
    </div> : <div class="file-viewer-status" role="status">{t("pdf.loading")}</div>}
  </div>;
}
