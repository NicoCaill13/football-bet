/** Adds n occurrences of a key to a tally (skip reasons, failures, statuses). */
export function tally<K extends string>(
  counts: Partial<Record<K, number>>,
  key: K,
  n = 1,
): void {
  counts[key] = (counts[key] ?? 0) + n;
}
