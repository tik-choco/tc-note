import { useEffect, useRef, useState } from "preact/hooks";
import type { JSX } from "preact";
import { usePopoverDismiss } from "../hooks/usePopoverDismiss";
import { Icon, type IconName } from "./Icon";

export interface ToolbarMenuItem {
  label: string;
  icon: IconName;
  onSelect: () => void;
  /** Set for items that open and close something (side panels). */
  checked?: boolean;
  /** Keyboard shortcut shown beside the label. */
  shortcut?: string;
  /** Draw a separator above this item. */
  separated?: boolean;
}

// The toolbar's "⋮" menu: the actions that read poorly as bare icons, each
// with its name.
export function ToolbarMenu(props: { label: string; items: ToolbarMenuItem[] }) {
  const { label, items } = props;
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const active = items.some((item) => item.checked);

  function close() {
    setOpen(false);
    triggerRef.current?.focus();
  }

  usePopoverDismiss(ref, open, close);

  useEffect(() => {
    if (open) listRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, [open]);

  function handleKeyDown(e: JSX.TargetedKeyboardEvent<HTMLDivElement>) {
    if (e.key === "Tab") {
      setOpen(false);
      return;
    }
    const buttons = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    let next: number;
    if (e.key === "ArrowDown") next = current + 1;
    else if (e.key === "ArrowUp") next = current - 1;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = buttons.length - 1;
    else return;
    e.preventDefault();
    buttons[(next + buttons.length) % buttons.length]?.focus();
  }

  return (
    <div class="toolbar-menu" ref={ref}>
      <button
        type="button"
        class={`icon-btn ${active ? "icon-btn--active" : ""}`}
        ref={triggerRef}
        onClick={() => setOpen((v) => !v)}
        title={label}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <Icon name="more-vert" />
      </button>
      {open && (
        <div class="toolbar-menu-list" role="menu" aria-label={label} ref={listRef} onKeyDown={handleKeyDown}>
          {items.map((item) => (
            <button
              key={item.icon}
              type="button"
              class={`toolbar-menu-item ${item.separated ? "toolbar-menu-item--separated" : ""}`}
              role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"}
              aria-checked={item.checked}
              onClick={() => {
                // Focus the trigger first so a dialog opened by the item has
                // somewhere to return focus to.
                close();
                item.onSelect();
              }}
            >
              <Icon name={item.icon} size={17} />
              <span class="toolbar-menu-label">{item.label}</span>
              {item.shortcut && <kbd class="toolbar-menu-shortcut" aria-hidden="true">{item.shortcut}</kbd>}
              {item.checked && <Icon name="check" size={15} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
