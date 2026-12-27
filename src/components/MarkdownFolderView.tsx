import type { JSX } from "preact";
import { useMemo, useRef } from "preact/hooks";
import { useT } from "../hooks/useAppSettings";
import type { MarkdownFolder } from "../hooks/useMarkdownFolder";
import { isBibtexBlock, type BibtexEntry } from "../lib/bibtex";
import { splitBlocks } from "../lib/blocks";
import { resolveFolderLink, resolveFolderWikiLink } from "../lib/markdownFolderLinks";
import { isMermaidBlock } from "../lib/mermaidDetect";
import { BibtexBlock } from "./BibtexBlock";
import { renderBlockHtml } from "./Block";
import { Icon } from "./Icon";
import { MermaidBlock } from "./MermaidBlock";
import "../styles/markdown-folder.css";

const NO_BIBLIOGRAPHY = new Map<string, BibtexEntry>();
const FRONT_MATTER = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/;

function MarkdownBody({ content }: { content: string }) {
  const { properties, blocks } = useMemo(() => {
    const text = content.replace(/\r\n?/g, "\n");
    const match = FRONT_MATTER.exec(text);
    return { properties: match?.[1], blocks: splitBlocks(match ? text.slice(match[0].length) : text) };
  }, [content]);
  return (
    <>
      {properties && <pre class="md-folder-properties">{properties}</pre>}
      {blocks.map((block, index) => (
        isMermaidBlock(block) ? <MermaidBlock key={index} text={block} />
          : isBibtexBlock(block) ? <BibtexBlock key={index} text={block} />
            : <div key={index} class="block-rendered" dangerouslySetInnerHTML={{ __html: renderBlockHtml(block, NO_BIBLIOGRAPHY) }} />
      ))}
    </>
  );
}

/** The files of a folder on this computer and the one being read. Read-only. */
export function MarkdownFolderView({ folder }: { folder: MarkdownFolder }) {
  const { files, selected, missing, name, loading, problem } = folder;
  const t = useT();
  const bodyRef = useRef<HTMLElement>(null);

  function open(path: string) {
    folder.select(path);
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }

  function onBodyClick(event: JSX.TargetedMouseEvent<HTMLElement>) {
    if (!(event.target instanceof Element) || !selected) return;
    // Task checkboxes would otherwise look toggled without the file changing.
    if (event.target.closest("input")) {
      event.preventDefault();
      return;
    }
    const wiki = event.target.closest<HTMLElement>("button.wiki-link")?.dataset.wikiTarget;
    if (wiki) {
      const file = resolveFolderWikiLink(files, wiki);
      if (file) open(file.path);
      return;
    }
    const href = event.target.closest("a")?.getAttribute("href");
    if (href == null) return;
    // Links must not navigate the app away.
    event.preventDefault();
    if (/^(https?:)?\/\//i.test(href)) window.open(href, "_blank", "noopener,noreferrer");
    else if (/^mailto:/i.test(href)) window.location.href = href;
    else {
      const file = resolveFolderLink(files, selected.path, href);
      if (file) open(file.path);
    }
  }

  const alert = problem && <p class="md-folder-alert" role="alert">{t(`pcFolder.${problem}`)}</p>;

  if (name === null) {
    return (
      <div class="md-folder md-folder--empty">
        <p>{t(folder.supported ? "pcFolder.intro" : "pcFolder.unsupported")}</p>
        {folder.supported && (
          <button type="button" class="md-folder-open" onClick={() => void folder.pick()}>
            <Icon name="folder" size={16} />
            {t("pcFolder.open")}
          </button>
        )}
        {alert}
      </div>
    );
  }

  return (
    <div class="md-folder">
      <div class="md-folder-bar">
        <span class="md-folder-title" title={name}>{name}</span>
        <span class="md-folder-badge">{t("pcFolder.readOnly")}</span>
        <button type="button" onClick={() => void folder.pick()} aria-label={t("pcFolder.change")} title={t("pcFolder.change")}>
          <Icon name="folder" size={15} />
        </button>
        <button type="button" onClick={folder.close} aria-label={t("pcFolder.close")} title={t("pcFolder.close")}>
          <Icon name="close" size={15} />
        </button>
      </div>
      {alert}
      {loading ? <p class="md-folder-hint" role="status">{t("pcFolder.loading")}</p> : (
        <div class="md-folder-panes">
          <ul class="md-folder-list" aria-label={t("pcFolder.list")}>
            {files.map(({ path }) => {
              const slash = path.lastIndexOf("/");
              return (
                <li key={path}>
                  <button type="button" title={path} aria-current={path === selected?.path || undefined} onClick={() => open(path)}>
                    <span class="md-folder-file">{path.slice(slash + 1)}</span>
                    {slash > 0 && <span class="md-folder-path">{path.slice(0, slash)}</span>}
                  </button>
                </li>
              );
            })}
            {files.length === 0 && <li class="md-folder-hint">{t("pcFolder.noFiles")}</li>}
          </ul>
          <article class="md-folder-body" ref={bodyRef} aria-label={selected?.path} onClick={onBodyClick}>
            {selected ? <MarkdownBody content={selected.content} /> : (
              <p class="md-folder-hint" role="status">
                {missing ? t("pcFolder.missing", { name: missing }) : t("pcFolder.choose")}
              </p>
            )}
          </article>
        </div>
      )}
    </div>
  );
}
