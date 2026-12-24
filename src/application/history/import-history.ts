import { HistoryRow } from '../../domain/history/history-row';
import { resolveFileSeason, SeasonLabel } from '../../domain/history/season';
import { pricesChanged, ScheduleFacts } from '../../domain/history/versioning';
import {
  normalizeName,
  resolveIdentity,
} from '../../domain/identity/identity-resolution';
import {
  ArtifactId,
  SeasonId,
  ProviderId,
  TeamId,
} from '../../domain/shared/ids';
import { CivilDate, Instant } from '../../domain/shared/instant';
import { resolveCompetition } from '../matches/resolve-competition';
import {
  findOrCreateMatch,
  recordMatchFacts,
} from '../matches/record-match-facts';
import { Clock } from '../ports/clock';
import {
  HistoricalDataSource,
  HistoricalSourceFile,
} from '../ports/historical-data-source';
import {
  CollectionId,
  fixtureKey,
  HistoryStore,
  HistoryUnitOfWork,
  snapshotKey,
  StoredMatchState,
} from '../ports/history-store';
import {
  FOOTBALL_DATA_CO_UK,
  FOOTBALL_DATA_CO_UK_SEED,
  REGULAR_SEASON_STAGE,
} from './history-reference';

export interface FileImportReport {
  readonly relativePath: string;
  readonly sha256: string;
  readonly artifactIsNew: boolean;
  readonly competitionCode: string | null;
  readonly season: SeasonLabel | null;
  readonly rowsRead: number;
  readonly rowsImported: number;
  readonly rowsSkippedUnresolvedIdentity: number;
  readonly matchesCreated: number;
  readonly scheduleVersions: number;
  readonly resultVersions: number;
  readonly eligibilityVersions: number;
  readonly snapshots: number;
  readonly queuedIdentities: number;
  readonly anomalies: readonly {
    readonly line: number;
    readonly code: string;
    readonly detail: string;
  }[];
}

export interface ImportHistoryReport {
  readonly collectionId: CollectionId;
  readonly toolVersion: string;
  readonly files: readonly FileImportReport[];
}

const compareDates = (a: CivilDate, b: CivilDate): number =>
  a.year - b.year || a.month - b.month || a.day - b.day;

const HISTORY_SCHEDULE = (row: HistoryRow): ScheduleFacts => ({
  scheduledKickoffAt: row.kickoff.scheduledKickoffAt,
  kickoffPrecision: row.kickoff.kickoffPrecision,
  status: 'SCHEDULED',
  isConfirmed: true,
  isNeutralVenue: false,
});

interface Counters {
  rowsImported: number;
  rowsSkippedUnresolvedIdentity: number;
  matchesCreated: number;
  scheduleVersions: number;
  resultVersions: number;
  eligibilityVersions: number;
  snapshots: number;
  queuedIdentities: number;
}

const emptyCounters = (): Counters => ({
  rowsImported: 0,
  rowsSkippedUnresolvedIdentity: 0,
  matchesCreated: 0,
  scheduleVersions: 0,
  resultVersions: 0,
  eligibilityVersions: 0,
  snapshots: 0,
  queuedIdentities: 0,
});

/**
 * Imports local historical files idempotently. Each file is one transaction: identical bytes
 * only add a collection link; changed bytes create a new artifact and new versions or snapshots
 * only for rows whose content changed. Unresolved identities are queued and their rows skipped,
 * never joined approximately. Missing odds are never substituted.
 */
export async function importHistory(deps: {
  readonly source: HistoricalDataSource;
  readonly store: HistoryStore;
  readonly clock: Clock;
}): Promise<ImportHistoryReport> {
  const { source, store, clock } = deps;
  const providerId = await store.seedReference(FOOTBALL_DATA_CO_UK_SEED);
  const collectionId = await store.openCollection({
    providerId,
    toolVersion: source.toolVersion,
    startedAt: clock.now(),
  });
  const files: FileImportReport[] = [];
  try {
    for (const relativePath of await source.listFiles()) {
      const file = await source.readFile(relativePath);
      const collectedAt = clock.now();
      files.push(
        await store.inTransaction((uow) =>
          importFile(uow, file, providerId, collectionId, collectedAt),
        ),
      );
    }
  } catch (error) {
    await store.closeCollection(collectionId, 'FAILED', clock.now());
    throw error;
  }
  await store.closeCollection(collectionId, 'COMPLETED', clock.now());
  return { collectionId, toolVersion: source.toolVersion, files };
}

async function importFile(
  uow: HistoryUnitOfWork,
  file: HistoricalSourceFile,
  providerId: ProviderId,
  collectionId: CollectionId,
  collectedAt: Instant,
): Promise<FileImportReport> {
  const anomalies = [...file.anomalies];
  const counters = emptyCounters();
  const { artifactId, isNew } = await uow.recordArtifact({
    providerId,
    collectionId,
    sha256: file.sha256,
    byteSize: file.byteSize,
    mediaType: file.mediaType,
    originalName: file.relativePath,
    collectedAt,
  });
  const report = (
    competitionCode: string | null,
    season: SeasonLabel | null,
  ): FileImportReport => ({
    relativePath: file.relativePath,
    sha256: file.sha256,
    artifactIsNew: isNew,
    competitionCode,
    season,
    rowsRead: file.rows.length,
    ...counters,
    anomalies,
  });

  if (file.rows.length === 0) {
    return report(null, null);
  }
  const divisions = [...new Set(file.rows.map((r) => r.division))];
  if (divisions.length !== 1) {
    anomalies.push({
      line: 0,
      code: 'MULTIPLE_DIVISIONS',
      detail: `File holds ${divisions.join(', ')}; one division per file is required.`,
    });
    return report(null, null);
  }
  const seasonResult = resolveFileSeason(
    file.rows.map((r) => r.date),
    file.directoryName,
  );
  if (!seasonResult.ok) {
    anomalies.push({
      line: 0,
      code: seasonResult.error,
      detail: file.relativePath,
    });
    return report(null, null);
  }
  const season = seasonResult.value;
  const firstRow = [...file.rows].sort((a, b) =>
    compareDates(a.date, b.date),
  )[0];

  const competition = await resolveCompetition(uow, {
    provider: { id: providerId, code: FOOTBALL_DATA_CO_UK },
    externalId: divisions[0],
    at: firstRow.kickoff.scheduledKickoffAt,
    artifactId,
  });
  if (!competition) {
    counters.queuedIdentities += 1;
    counters.rowsSkippedUnresolvedIdentity = file.rows.length;
    return report(null, season);
  }
  const sortedDates = file.rows.map((r) => r.date).sort(compareDates);
  const seasonId = await uow.ensureSeason({
    competitionId: competition.id,
    label: season,
    startsOn: sortedDates[0],
    endsOn: sortedDates[sortedDates.length - 1],
  });

  const teamIds = await resolveTeams(
    uow,
    file.rows,
    providerId,
    artifactId,
    { competition: competition.code, season },
    counters,
  );
  for (const teamId of new Set(teamIds.values())) {
    await uow.ensureAffiliation(teamId, seasonId);
  }

  await importRows(uow, file.rows, {
    seasonId,
    teamIds,
    artifactId,
    collectedAt,
    counters,
    anomalies,
  });
  return report(competition.code, season);
}

type Anomalies = {
  readonly line: number;
  readonly code: string;
  readonly detail: string;
}[];

interface RowContext {
  readonly artifactId: ArtifactId;
  readonly collectedAt: Instant;
  readonly counters: Counters;
  readonly anomalies: Anomalies;
}

/** Imports the rows whose teams are known, then reports stored results absent from the file. */
async function importRows(
  uow: HistoryUnitOfWork,
  rows: readonly HistoryRow[],
  ctx: RowContext & {
    readonly seasonId: SeasonId;
    readonly teamIds: ReadonlyMap<string, TeamId>;
  },
): Promise<void> {
  const { counters, anomalies } = ctx;
  const state = new Map(
    await uow.loadSeasonState(ctx.seasonId, REGULAR_SEASON_STAGE),
  );
  const seenFixtures = new Set<string>();
  for (const row of rows) {
    const home = ctx.teamIds.get(row.homeTeamName);
    const away = ctx.teamIds.get(row.awayTeamName);
    if (home === undefined || away === undefined) {
      counters.rowsSkippedUnresolvedIdentity += 1;
      continue;
    }
    if (home === away) {
      anomalies.push({
        line: row.line,
        code: 'SAME_TEAM',
        detail: row.homeTeamName,
      });
      continue;
    }
    const key = fixtureKey(home, away);
    if (seenFixtures.has(key)) {
      anomalies.push({
        line: row.line,
        code: 'DUPLICATE_FIXTURE',
        detail: `${row.homeTeamName} - ${row.awayTeamName}`,
      });
      continue;
    }
    seenFixtures.add(key);
    const { match, created } = await findOrCreateMatch(uow, state, {
      seasonId: ctx.seasonId,
      stageCode: REGULAR_SEASON_STAGE,
      homeTeamId: home,
      awayTeamId: away,
    });
    if (created) counters.matchesCreated += 1;
    await importRow(uow, row, match, ctx);
    counters.rowsImported += 1;
  }

  if (counters.rowsSkippedUnresolvedIdentity === 0) {
    for (const [key, match] of state) {
      if (!seenFixtures.has(key) && match.latestResult !== null) {
        anomalies.push({
          line: 0,
          code: 'MATCH_MISSING_FROM_FILE',
          detail: `Stored match ${match.matchId} has a result but is absent from this file.`,
        });
      }
    }
  }
}

async function resolveTeams(
  uow: HistoryUnitOfWork,
  rows: readonly HistoryRow[],
  providerId: ProviderId,
  artifactId: ArtifactId,
  scope: Readonly<Record<string, string>>,
  counters: Counters,
): Promise<Map<string, TeamId>> {
  const firstSeen = new Map<string, Instant>();
  for (const row of rows) {
    for (const name of [row.homeTeamName, row.awayTeamName]) {
      const at = row.kickoff.scheduledKickoffAt;
      const known = firstSeen.get(name);
      if (known === undefined || at < known) firstSeen.set(name, at);
    }
  }
  const resolved = new Map<string, TeamId>();
  for (const name of [...firstSeen.keys()].sort()) {
    const at = firstSeen.get(name) as Instant;
    const resolution = resolveIdentity(
      {
        providerId,
        entityType: 'TEAM',
        externalId: name,
        observedName: name,
        scope,
        at,
      },
      await uow.findMappings(providerId, 'TEAM', name),
      await uow.findAliasesByNormalizedName('TEAM', normalizeName(name)),
    );
    if (resolution.status === 'RESOLVED') {
      resolved.set(name, resolution.internalId as TeamId);
    } else {
      await uow.enqueueResolution(resolution.entry, artifactId);
      counters.queuedIdentities += 1;
    }
  }
  return resolved;
}

async function importRow(
  uow: HistoryUnitOfWork,
  row: HistoryRow,
  match: StoredMatchState,
  { artifactId, collectedAt, counters, anomalies }: RowContext,
): Promise<void> {
  if (row.score === null && match.latestResult !== null) {
    anomalies.push({
      line: row.line,
      code: 'RESULT_REMOVED',
      detail: 'Score absent while a result is stored; nothing written.',
    });
  }
  const outcome = await recordMatchFacts(uow, {
    match,
    facts: {
      schedule: HISTORY_SCHEDULE(row),
      result: row.score && {
        facts: {
          kind: 'REGULATION_FINAL',
          homeGoals: row.score.home,
          awayGoals: row.score.away,
        },
        wentBeyondRegulation: false,
      },
    },
    artifactId,
    collectedAt,
    reconstructed: true,
  });
  if (outcome.scheduleWritten) counters.scheduleVersions += 1;
  if (outcome.resultWritten) counters.resultVersions += 1;
  if (outcome.eligibilityWritten) counters.eligibilityVersions += 1;
  anomalies.push(...outcome.notes.map((n) => ({ line: row.line, ...n })));

  for (const odds of row.odds) {
    const key = snapshotKey(odds.operator, odds.market, odds.phase);
    if (match.snapshotArtifactKeys.has(`${artifactId}|${key}`)) continue;
    if (!pricesChanged(match.latestPrices.get(key) ?? null, odds.prices))
      continue;
    await uow.insertSnapshot({
      matchId: match.matchId,
      operator: odds.operator,
      market: odds.market,
      phase: odds.phase,
      sourceArtifactId: artifactId,
      prices: odds.prices,
    });
    counters.snapshots += 1;
  }
}
