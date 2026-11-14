import { consumeVaultLink } from "@tik-choco/mistvault";

let pendingCode: string | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function captureVaultLink(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const code = consumeVaultLink();
    if (!code) return false;
    pendingCode = code;
    notify();
    return true;
  } catch {
    return false;
  }
}

export function hasPendingVaultLink(): boolean {
  return pendingCode !== null;
}

export function subscribeVaultLink(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function confirmVaultLink(importCode: (code: string) => boolean): boolean {
  if (!pendingCode || !importCode(pendingCode)) return false;
  pendingCode = null;
  notify();
  return true;
}

export function cancelVaultLink(): void {
  pendingCode = null;
  notify();
}

captureVaultLink();
