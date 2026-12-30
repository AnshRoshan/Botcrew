// Build these from the already scoped and bounded board rows. Do not add database
// reads, change the existing list windows, or turn windowed counts into totals.
type ProjectRow = { projectId: string };

function countProjects(rows: readonly ProjectRow[]) {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const id = row.projectId;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

export function boardSummaryIndexes<T extends { skillId: string }>(
  sources: readonly ProjectRow[], findings: readonly ProjectRow[], versions: readonly T[],
) {
  const skillVersions = new Map<string, T>();
  for (const version of versions) {
    const id = version.skillId;
    // The database groups by skill. Retain the previous first-match behavior even
    // if a future input ever contains duplicated IDs.
    if (!skillVersions.has(id)) skillVersions.set(id, version);
  }
  return { sourceCounts: countProjects(sources), findingCounts: countProjects(findings), skillVersions };
}
