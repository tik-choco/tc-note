export function writeStores(values: Record<string, string | null>, preserveOrder = false, storage = localStorage): void {
  const originals = Object.fromEntries(Object.keys(values).map((key) => [key, storage.getItem(key)]));
  const keys = Object.keys(values).filter((key) => values[key] !== originals[key]);
  if (!preserveOrder) {
    // Keep space freed by shrinking values available until rollback has finished.
    keys.sort((a, b) => ((values[b]?.length ?? 0) - (originals[b]?.length ?? 0)) -
      ((values[a]?.length ?? 0) - (originals[a]?.length ?? 0)));
  }
  const put = (key: string, value: string | null) => {
    if (value === null) storage.removeItem(key);
    else storage.setItem(key, value);
  };
  const written: string[] = [];
  try {
    for (const key of keys) {
      put(key, values[key]);
      written.push(key);
    }
  } catch (error) {
    const retry: string[] = [];
    for (const key of written.reverse()) {
      try { put(key, originals[key]); } catch { retry.push(key); }
    }
    for (const key of retry) {
      try { put(key, originals[key]); } catch { /* Surface the original write failure. */ }
    }
    throw error;
  }
}
