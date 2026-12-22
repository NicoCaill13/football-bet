import { CoverageReport } from '../../application/history/coverage-report';
import { ImportHistoryReport } from '../../application/history/import-history';

const pad = (v: string | number, n: number): string => String(v).padEnd(n);

export function formatImportSummary(report: ImportHistoryReport): string {
  const lines = [
    `Collection ${report.collectionId}`,
    `Tool: ${report.toolVersion}`,
    '',
    [
      pad('file', 14),
      pad('comp', 5),
      pad('season', 10),
      pad('new', 4),
      pad('read', 5),
      pad('ok', 5),
      pad('skip', 5),
      pad('match+', 7),
      pad('sched', 6),
      pad('res', 5),
      pad('elig', 5),
      pad('odds', 6),
      pad('queue', 6),
      'anom',
    ].join(''),
  ];
  for (const f of report.files) {
    lines.push(
      [
        pad(f.relativePath, 14),
        pad(f.competitionCode ?? '-', 5),
        pad(f.season ?? '-', 10),
        pad(f.artifactIsNew ? 'y' : 'n', 4),
        pad(f.rowsRead, 5),
        pad(f.rowsImported, 5),
        pad(f.rowsSkippedUnresolvedIdentity, 5),
        pad(f.matchesCreated, 7),
        pad(f.scheduleVersions, 6),
        pad(f.resultVersions, 5),
        pad(f.eligibilityVersions, 5),
        pad(f.snapshots, 6),
        pad(f.queuedIdentities, 6),
        f.anomalies.length,
      ].join(''),
    );
  }
  const byCode = new Map<string, number>();
  for (const a of report.files.flatMap((f) => f.anomalies)) {
    byCode.set(a.code, (byCode.get(a.code) ?? 0) + 1);
  }
  lines.push('', 'Anomalies by code:');
  if (byCode.size === 0) lines.push('  none');
  for (const [code, n] of [...byCode].sort())
    lines.push(`  ${pad(code, 32)}${n}`);
  return lines.join('\n');
}

export function formatCoverage(report: CoverageReport): string {
  const oddsKeys = [
    ...new Set(report.lines.flatMap((l) => Object.keys(l.oddsMatches))),
  ].sort();
  const lines = [
    `Current season (unplayed matches are not missing): ${report.currentSeason}`,
    `Markets without any source price: ${report.uncoveredMarkets.join(', ')} (probabilistic evaluation only)`,
    `Pending identity resolutions: ${JSON.stringify(report.pendingResolutions)}`,
    '',
    [
      pad('comp', 5),
      pad('season', 10),
      pad('matches', 8),
      pad('expect', 7),
      pad('status', 17),
      pad('results', 8),
      pad('timed', 6),
      'role',
    ].join(''),
  ];
  for (const l of report.lines) {
    lines.push(
      [
        pad(l.competitionCode, 5),
        pad(l.season, 10),
        pad(l.matches, 8),
        pad(l.expected ?? '-', 7),
        pad(l.status, 17),
        pad(l.matchesWithResult, 8),
        pad(l.matchesWithExactTime, 6),
        l.role,
      ].join(''),
    );
  }
  lines.push(
    '',
    'Odds coverage (matches with a complete snapshot), operator|market|phase:',
  );
  for (const key of oddsKeys) {
    const cells = report.lines
      .filter((l) => (l.oddsMatches[key] ?? 0) < l.matches)
      .map(
        (l) =>
          `${l.competitionCode} ${l.season}: ${l.oddsMatches[key] ?? 0}/${l.matches}`,
      );
    lines.push(
      `  ${key}: ${cells.length === 0 ? 'complete on every season' : `gaps -> ${cells.join('; ')}`}`,
    );
  }
  return lines.join('\n');
}
