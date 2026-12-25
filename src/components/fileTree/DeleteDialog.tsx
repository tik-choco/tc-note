import { createPortal } from "preact/compat";
import { useRef } from "preact/hooks";
import { useT } from "../../hooks/useAppSettings";
import { useModalA11y } from "../../hooks/useModalA11y";

export function DeleteDialog({ message, onConfirm, onClose }: {
  message: string;
  onConfirm(): void;
  onClose(): void;
}) {
  const t = useT();
  const confirmRef = useRef<HTMLButtonElement>(null);
  const modalRef = useModalA11y(onClose, { initialFocus: () => confirmRef.current });

  return createPortal(
    <div class="file-tree-dialog-overlay" onClick={onClose}>
      <div class="file-tree-dialog" role="alertdialog" aria-modal="true" aria-label={t("files.delete")}
        aria-describedby="file-tree-dialog-message" ref={modalRef}
        onClick={event => event.stopPropagation()}
        onKeyDown={event => {
          if (event.key !== "Escape") return;
          // Escape also clears the selection; here it only backs out.
          event.stopPropagation();
          onClose();
        }}>
        <p id="file-tree-dialog-message">{message}</p>
        <div class="file-tree-dialog-actions">
          <button type="button" onClick={onClose}>{t("files.cancel")}</button>
          <button type="button" class="file-tree-dialog-danger" ref={confirmRef} onClick={onConfirm}>{t("files.delete")}</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
