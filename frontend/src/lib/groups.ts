// Group the sidebar's chat list by recency. Pure (takes `now`), so it is testable.

export type GroupLabel = "Today" | "Yesterday" | "Previous 7 days" | "Older";
export const GROUP_ORDER: GroupLabel[] = ["Today", "Yesterday", "Previous 7 days", "Older"];

/** Calendar-day buckets in the viewer's local time. Future or unparseable dates count as Today. */
export function groupFor(iso: string, now: Date): GroupLabel {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return "Today";
  // Date.UTC on the local Y/M/D keeps the day count exact across DST changes.
  const diff = Math.round(
    (Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - Date.UTC(t.getFullYear(), t.getMonth(), t.getDate())) /
      86_400_000,
  );
  if (diff <= 0) return "Today";
  if (diff === 1) return "Yesterday";
  if (diff <= 7) return "Previous 7 days";
  return "Older";
}

/** Keeps the input order inside each group (the API sends newest first); empty groups are dropped. */
export function groupByDate<T extends { updated_at: string }>(
  items: T[],
  now: Date = new Date(),
): Array<{ label: GroupLabel; items: T[] }> {
  const buckets = new Map<GroupLabel, T[]>();
  for (const item of items) {
    const g = groupFor(item.updated_at, now);
    const list = buckets.get(g);
    if (list) list.push(item);
    else buckets.set(g, [item]);
  }
  return GROUP_ORDER.filter((l) => buckets.has(l)).map((label) => ({ label, items: buckets.get(label)! }));
}
