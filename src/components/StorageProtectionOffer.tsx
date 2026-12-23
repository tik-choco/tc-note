import { useState } from "preact/hooks";
import { useT } from "../hooks/useAppSettings";
import { requestStorageProtection, type StorageProtectionResult } from "../hooks/useStorageProtection";
import type { TranslationKey } from "../lib/i18n";

const dismissedKey = "tc-note:storage-protection-dismissed";

export function StorageProtectionOffer({ hasSaved }: { hasSaved: boolean }) {
  const t = useT();
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(dismissedKey) === "1";
    } catch {
      return false;
    }
  });
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<StorageProtectionResult>();

  function dismiss() {
    setDismissed(true);
    try {
      localStorage.setItem(dismissedKey, "1");
    } catch {
      // The offer can still be dismissed for this session.
    }
  }

  async function protect() {
    setPending(true);
    dismiss();
    setResult(await requestStorageProtection());
    setPending(false);
  }

  if (!hasSaved || (dismissed && !pending && !result)) return null;

  const message: TranslationKey = result ? `storageProtection.${result}` : "storageProtection.offer";
  return (
    <div class="storage-protection">
      <span role="status">{t(message)}</span>
      <div class="storage-protection-actions">
        {!result && (
          <button type="button" class="pwa-prompt-update" onClick={protect} disabled={pending}>
            {t("storageProtection.protect")}
          </button>
        )}
        <button
          type="button"
          class="pwa-prompt-later"
          disabled={pending}
          onClick={result ? () => setResult(undefined) : dismiss}
        >
          {t(result ? "appSettings.close" : "storageProtection.dismiss")}
        </button>
      </div>
    </div>
  );
}
