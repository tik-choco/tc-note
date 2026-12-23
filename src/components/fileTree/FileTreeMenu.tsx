import type { JSX } from "preact";
import { createPortal } from "preact/compat";
import { useLayoutEffect, useRef } from "preact/hooks";
import { usePopoverDismiss } from "../../hooks/usePopoverDismiss";
import { isImeComposing } from "../../lib/util";
import { FileTreeIcon, type FileTreeIconName } from "./FileTreeIcon";

export interface FileTreeMenuItem {
  label: string;
  icon: FileTreeIconName;
  run: () => void;
  level?: number;
  danger?: boolean;
  submenu?: boolean;
}

export function FileTreeMenu({ items, anchor, label, onDismiss, onCancel }: {
  items: FileTreeMenuItem[];
  anchor: { x: number; y: number };
  label: string;
  onDismiss(): void;
  onCancel(): void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  usePopoverDismiss(ref, true, onDismiss);

  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    const fit = () => {
      menu.style.left = `${Math.max(8, Math.min(anchor.x, window.innerWidth - menu.offsetWidth - 8))}px`;
      menu.style.top = `${Math.max(8, Math.min(anchor.y, window.innerHeight - menu.offsetHeight - 8))}px`;
    };
    fit();
    menu.querySelector("button")?.focus();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [anchor]);

  function onKeyDown(event: JSX.TargetedKeyboardEvent<HTMLDivElement>) {
    if (isImeComposing(event)) return;
    const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    switch (event.key) {
      case "ArrowDown": buttons[(index + 1) % buttons.length]?.focus(); break;
      case "ArrowUp": buttons[(index + buttons.length - 1) % buttons.length]?.focus(); break;
      case "Home": buttons[0]?.focus(); break;
      case "End": buttons.at(-1)?.focus(); break;
      case "Escape": onCancel(); break;
      case "Tab":
        onCancel();
        return;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  return createPortal(
    <div class="file-tree-menu" role="menu" aria-label={label} ref={ref} onKeyDown={onKeyDown}
      onContextMenu={event => event.preventDefault()}>
      {items.map(({ label, icon, run, level = 0, danger, submenu }, index) => (
        <button key={index} type="button" role="menuitem" tabIndex={-1} title={label}
          class={danger ? "file-tree-menu-danger" : undefined}
          aria-haspopup={submenu ? "menu" : undefined} style={{ "--file-tree-indent": `${level * 10}px` }} onClick={run}>
          <FileTreeIcon name={icon} />
          <span>{label}</span>
          {submenu && <FileTreeIcon name="chevron-right" />}
        </button>
      ))}
    </div>,
    document.body,
  );
}
