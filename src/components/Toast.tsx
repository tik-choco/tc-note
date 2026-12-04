import { useT } from "../hooks/useAppSettings";
import type { TranslationKey } from "../lib/i18n";
import { Icon } from "./Icon";

export interface ToastState {
  message: string;
  onAction?: () => void;
  actionLabel?: TranslationKey;
}

export interface ToastItem extends ToastState {
  id: number;
}

export function Toast(props: { toasts: ToastItem[]; onDismiss: (id: number) => void }) {
  const { toasts, onDismiss } = props;
  const t = useT();
  if (toasts.length === 0) return null;
  return (
    <div class="toast-stack">
      {toasts.map((toast) => (
        <div key={toast.id} class="toast" role="status">
          <span>{toast.message}</span>
          {toast.onAction && (
            <button
              type="button"
              class="toast-undo"
              onClick={() => {
                toast.onAction?.();
                onDismiss(toast.id);
              }}
            >
              {t(toast.actionLabel ?? "toast.undo")}
            </button>
          )}
          <button type="button" class="toast-close" onClick={() => onDismiss(toast.id)} aria-label={t("toast.close")}>
            <Icon name="close" size={15} />
          </button>
        </div>
      ))}
    </div>
  );
}
