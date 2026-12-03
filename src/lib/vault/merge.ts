export function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function mergeRecords<T extends { id: string; updatedAt: number }>(
  left: T[], right: T[], leftDeleted: Record<string, number>, rightDeleted: Record<string, number>,
): { records: T[]; deleted: Record<string, number> } {
  const records = new Map<string, T>();
  for (const record of [...left, ...right]) {
    const previous = records.get(record.id);
    if (!previous || record.updatedAt > previous.updatedAt ||
        (record.updatedAt === previous.updatedAt && compare(JSON.stringify(record), JSON.stringify(previous)) > 0)) {
      records.set(record.id, record);
    }
  }
  const deleted: Record<string, number> = Object.create(null);
  for (const [key, at] of [...Object.entries(leftDeleted), ...Object.entries(rightDeleted)]) {
    if (!Object.hasOwn(deleted, key) || at > deleted[key]) deleted[key] = at;
  }
  for (const key of Object.keys(deleted)) {
    const record = records.get(key);
    if (record && deleted[key] >= record.updatedAt) records.delete(key);
    else if (record) delete deleted[key];
  }
  return {
    records: Array.from(records.values()).sort((a, b) => compare(a.id, b.id)),
    deleted: Object.fromEntries(Object.entries(deleted).sort(([a], [b]) => compare(a, b))),
  };
}

