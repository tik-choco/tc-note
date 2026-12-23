import { useEffect, useState } from "preact/hooks";

export type StorageProtectionResult = "granted" | "denied" | "failed" | "unsupported";

/** Asks the browser to keep this site's storage. */
export async function requestStorageProtection(): Promise<StorageProtectionResult> {
  try {
    const storage = navigator.storage;
    if (typeof storage?.persisted === "function" && (await storage.persisted())) return "granted";
    if (typeof storage?.persist !== "function") return "unsupported";
    return (await storage.persist()) ? "granted" : "denied";
  } catch {
    return "failed";
  }
}

/** Whether local notes are safe from automatic removal. `null` until known, so
 * the warning doesn't flash on every launch. */
export function useStorageProtection() {
  const [isProtected, setProtected] = useState<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function check() {
      let persisted = false;
      try {
        persisted = (await navigator.storage?.persisted?.()) ?? false;
      } catch {
        // Unknown counts as unprotected.
      }
      if (!cancelled) setProtected(persisted);
    }
    void check();
    return () => {
      cancelled = true;
    };
  }, []);

  async function request() {
    const result = await requestStorageProtection();
    setProtected(result === "granted");
    return result;
  }

  return { isProtected, request };
}
