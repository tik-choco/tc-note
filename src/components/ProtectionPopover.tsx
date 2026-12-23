import type { JSX } from "preact";
import { createPortal } from "preact/compat";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { useT } from "../hooks/useAppSettings";
import { usePopoverDismiss } from "../hooks/usePopoverDismiss";
import { useStorageProtection } from "../hooks/useStorageProtection";
import "../styles/small-popovers.css";

export function ProtectionPopover({ anchor, onClose, showToast }: {
  anchor: DOMRect;
  onClose(): void;
  showToast(text: string): void;
}) {
  const t = useT();
  const { isProtected, request } = useStorageProtection();
  const [pending, setPending] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const label = t("storageProtection.section");

  useLayoutEffect(() => {
    trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.focus({ preventScroll: true });
  }, []);

  usePopoverDismiss(ref, true, () => {
    if (ref.current?.contains(document.activeElement)) trigger.current?.focus();
    onClose();
  });

  async function enable() {
    if (pending || isProtected !== false) return;
    setPending(true);
    const result = await request();
    setPending(false);
    showToast(t(`share.protection.${result}`));
  }

  const position: JSX.CSSProperties = {
    "--small-popover-x": anchor.right + "px",
    "--small-popover-y": (anchor.bottom + 6) + "px",
  };
  return createPortal(
    <div class="small-popover protection-popover" ref={ref} role="dialog" aria-label={label}
      tabIndex={-1} style={position} onClick={event => event.stopPropagation()}>
      <span>{label}</span>
      <div class="protection-popover-toggle" role="group" aria-label={label} aria-busy={pending}>
        <button type="button" aria-pressed={isProtected === false} disabled={isProtected !== false || pending}>
          {t("share.protection.off")}
        </button>
        <button type="button" aria-pressed={isProtected === true} disabled={isProtected !== false || pending}
          onClick={() => void enable()}>
          {t("share.protection.on")}
        </button>
      </div>
    </div>,
    document.body,
  );
}
