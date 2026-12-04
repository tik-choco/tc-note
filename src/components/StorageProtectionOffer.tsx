import { useState } from "preact/hooks";
import { useT } from "../hooks/useAppSettings";
import type { TranslationKey } from "../lib/i18n";

const dismissedKey = "tc-note:storage-protection-dismissed";

type Result = "granted" | "denied" | "failed" | "unsupported";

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
  const [result, setResult] = useState<Result>();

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
    try {
      const storage = navigator.storage;
      if (typeof storage?.persisted === "function" && await storage.persisted()) {
        setResult("granted");
      } else if (typeof storage?.persist === "function") {
        setResult(await storage.persist() ? "granted" : "denied");
      } else {
        setResult("unsupported");
      }
    } catch {
      setResult("failed");
    } finally {
      setPending(false);
    }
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
