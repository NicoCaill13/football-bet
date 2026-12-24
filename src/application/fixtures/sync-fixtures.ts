import { deriveEligibility } from '../../domain/eligibility/eligibility';
import { FixtureObservation } from '../../domain/fixtures/fixture-observation';
import {
  estimateScheduleAvailableAt,
  nextVersion,
  resultChanged,
  ScheduleFacts,
  scheduleChanged,
} from '../../domain/history/versioning';
import {
  normalizeName,
  resolveIdentity,
} from '../../domain/identity/identity-resolution';
import {
  MIN_AGREEING_MATCHES,
  proposeTeamCandidates,
  StoredFinished,
} from '../../domain/identity/match-evidence';
import { seasonLabelFromStartYear } from '../../domain/history/season';
import {
  ArtifactId,
  CompetitionId,
  ProviderId,
  TeamId,
} from '../../domain/shared/ids';
import { CivilDate, Instant } from '../../domain/shared/instant';
import {
  estimateResultAvailableAt,
  TimestampQuality,
} from '../../domain/temporal/availability';
import { Clock } from '../ports/clock';
import { FixtureBatch, FixtureSource } from '../ports/fixture-source';
import {
  CollectionId,
  fixtureKey,
  HistoryStore,
  HistoryUnitOfWork,
  ReferenceSeed,
  StoredMatchState,
} from '../ports/history-store';
import { REGULAR_SEASON_STAGE } from '../history/history-reference';
import { COMPETITION_CATALOG } from '../../domain/competition/competition-catalog';
import {
  findSeasonFormat,
  SeasonAvailability,
} from '../../domain/competition/season-format';

/**
 * Pre-match calendar synchronisation (spec 2: OBSERVED schedule and result versions, collected
 * now). Schedules are OBSERVED with availableAt = collection instant. Finished results are
 * OBSERVED with resultAvailableAt = first collection of the final result (spec 2: no official
 * time available). A version is written only when content changes; identical re-syncs only add
 * a collection link. Matches whose teams are unresolved are skipped and their teams queued,
 * with evidence-based candidates (exact kickoff + score agreement) when available.
 *
 * Exception: seasons declared RECONSTRUCTED in the season formats were collected after the fact.
 * The first schedule version, and the first result of a match finished in 90 minutes, are then
 * ESTIMATED with the same rules as the CSV import. Extra time, penalties, awards and any later
 * correction stay OBSERVED.
 */
export const FOOTBALL_DATA_ORG = 'FOOTBALL_DATA_ORG';

export const FOOTBALL_DATA_ORG_SEED: ReferenceSeed = {
  provider: { code: FOOTBALL_DATA_ORG, name: 'football-data.org' },
  competitions: COMPETITION_CATALOG.map((c) => ({
    code: c.code,
    name: c.name,
    kind: c.kind,
  })),
  operators: [],
  // Free tier only; UEL / UECL (EL / ECL) are paid and deliberately absent.
  competitionMappings: {
    FL1: 'L1',
    PD: 'LL',
    PL: 'PL',
    SA: 'SA',
    BL1: 'BUN',
    CL: 'UCL',
    PPL: 'PPL',
    DED: 'DED',
  },
};

export interface SyncTarget {
  readonly providerCompetitionCode: string;
  readonly seasonStartYear: number;
}

/** Causes that make the calendar of one target incomplete, hence the whole collection FAILED. */
export type SyncFailure =
  | 'FETCH_ERROR'
  | 'HTTP_ERROR'
  | 'INVALID_JSON'
  | 'INVALID_PAYLOAD'
  | 'NO_SEASON'
  | 'COMPETITION_UNRESOLVED'
  | 'STAGE_NOT_IN_FORMAT';

export interface SyncBatchReport {
  readonly target: SyncTarget;
  /** Null when the target is complete; unresolved teams alone do not make it incomplete. */
  readonly failure: SyncFailure | null;
  readonly requestPath: string;
  /** Null when no HTTP response was obtained. */
  readonly httpStatus: number | null;
  readonly sha256: string | null;
  readonly artifactIsNew: boolean;
  readonly competitionCode: string | null;
  readonly season: string | null;
  readonly observations: number;
  readonly matchesCreated: number;
  readonly scheduleVersions: number;
  readonly resultVersions: number;
  /** Part of resultVersions whose availability is ESTIMATED (reconstructed seasons). */
  readonly estimatedResultVersions: number;
  readonly eligibilityVersions: number;
  readonly skippedUnresolvedTeams: number;
  readonly queuedTeams: number;
  readonly teamCandidatesProposed: number;
  /** Stored kickoff (e.g. CSV + Europe/London assumption) differing from the provider UTC. */
  readonly kickoffChanges: number;
  readonly resultCorrections: number;
  readonly anomalies: readonly {
    readonly externalMatchId: string | null;
    readonly code: string;
    readonly detail: string;
  }[];
}

export interface SyncReport {
  readonly collectionId: string;
  readonly toolVersion: string;
  /** Stored status of the collection: FAILED as soon as one target is incomplete. */
  readonly status: 'COMPLETED' | 'FAILED';
  readonly batches: readonly SyncBatchReport[];
}

const toCivil = (iso: string): CivilDate => ({
  year: Number(iso.slice(0, 4)),
  month: Number(iso.slice(5, 7)),
  day: Number(iso.slice(8, 10)),
});

const scheduleFacts = (
  o: FixtureObservation,
  isNeutralVenue: boolean,
): ScheduleFacts => ({
  scheduledKickoffAt: o.kickoff.scheduledKickoffAt,
  kickoffPrecision: o.kickoff.kickoffPrecision,
  status: o.status,
  isConfirmed: o.isConfirmed,
  isNeutralVenue,
});

const NO_COUNTS = {
  matchesCreated: 0,
  scheduleVersions: 0,
  resultVersions: 0,
  estimatedResultVersions: 0,
  eligibilityVersions: 0,
  skippedUnresolvedTeams: 0,
  queuedTeams: 0,
  teamCandidatesProposed: 0,
  kickoffChanges: 0,
  resultCorrections: 0,
};

/** No response at all (network error, refused request): reported, the other targets still run. */
const fetchFailure = (target: SyncTarget, error: unknown): SyncBatchReport => ({
  target,
  failure: 'FETCH_ERROR',
  requestPath: `${target.providerCompetitionCode}/${target.seasonStartYear}`,
  httpStatus: null,
  sha256: null,
  artifactIsNew: false,
  competitionCode: null,
  season: null,
  observations: 0,
  ...NO_COUNTS,
  anomalies: [
    {
      externalMatchId: null,
      code: 'FETCH_ERROR',
      detail: error instanceof Error ? error.message : String(error),
    },
  ],
});

/** Why a batch carries no usable season. */
function unusableBatchFailure(batch: FixtureBatch): SyncFailure {
  if (batch.httpStatus !== 200) return 'HTTP_ERROR';
  const codes = batch.anomalies.map((a) => a.code);
  if (codes.includes('INVALID_JSON')) return 'INVALID_JSON';
  if (codes.includes('INVALID_PAYLOAD')) return 'INVALID_PAYLOAD';
  return 'NO_SEASON';
}

/**
 * Every target is processed even after a failure and valid batches are kept, but the collection
 * is COMPLETED only when all of them are complete.
 */
export async function syncFixtures(deps: {
  readonly source: FixtureSource;
  readonly store: HistoryStore;
  readonly clock: Clock;
  readonly targets: readonly SyncTarget[];
  /** Minimum exactly agreeing finished matches to propose a team candidate. */
  readonly minAgreeingMatches?: number;
}): Promise<SyncReport> {
  const { source, store, clock } = deps;
  const minAgreeing = deps.minAgreeingMatches ?? MIN_AGREEING_MATCHES;
  const providerId = await store.seedReference(FOOTBALL_DATA_ORG_SEED);
  const collectionId = await store.openCollection({
    providerId,
    toolVersion: source.toolVersion,
    startedAt: clock.now(),
    kind: 'API_SYNC',
  });
  const batches: SyncBatchReport[] = [];
  let status: SyncReport['status'];
  try {
    for (const target of deps.targets) {
      let batch: FixtureBatch;
      try {
        batch = await source.fetchSeason(
          target.providerCompetitionCode,
          target.seasonStartYear,
        );
      } catch (error) {
        batches.push(fetchFailure(target, error));
        continue;
      }
      const collectedAt = clock.now();
      batches.push(
        await store.inTransaction((uow) =>
          applyBatch(
            uow,
            batch,
            target,
            providerId,
            collectionId,
            collectedAt,
            minAgreeing,
          ),
        ),
      );
    }
    status = batches.some((b) => b.failure !== null) ? 'FAILED' : 'COMPLETED';
    await store.closeCollection(collectionId, status, clock.now());
  } catch (error) {
    await store.closeCollection(collectionId, 'FAILED', clock.now());
    throw error;
  }
  return { collectionId, toolVersion: source.toolVersion, status, batches };
}

async function applyBatch(
  uow: HistoryUnitOfWork,
  batch: FixtureBatch,
  target: SyncTarget,
  providerId: ProviderId,
  collectionId: CollectionId,
  collectedAt: Instant,
  minAgreeingMatches: number,
): Promise<SyncBatchReport> {
  const anomalies = [...batch.anomalies];
  const c = { ...NO_COUNTS };
  const base = {
    target,
    requestPath: batch.requestPath,
    httpStatus: batch.httpStatus,
    observations: batch.observations.length,
  };
  if (batch.httpStatus !== 200 || batch.season === null) {
    const failure = unusableBatchFailure(batch);
    return {
      ...base,
      failure,
      sha256: batch.httpStatus === 200 ? batch.sha256 : null,
      artifactIsNew: false,
      competitionCode: null,
      season: null,
      ...c,
      anomalies: anomalies.some((a) => a.code === failure)
        ? anomalies
        : [
            ...anomalies,
            {
              externalMatchId: null,
              code: failure,
              detail: String(batch.httpStatus),
            },
          ],
    };
  }
  const { artifactId, isNew } = await uow.recordArtifact({
    providerId,
    collectionId,
    sha256: batch.sha256,
    byteSize: batch.byteSize,
    mediaType: batch.mediaType,
    originalName: batch.requestPath,
    collectedAt,
  });
  const season = seasonLabelFromStartYear(batch.season.startYear);
  const report = (
    competitionCode: string | null,
    failure: SyncFailure | null,
  ): SyncBatchReport => ({
    ...base,
    failure,
    sha256: batch.sha256,
    artifactIsNew: isNew,
    competitionCode,
    season,
    ...c,
    anomalies,
  });

  const competition = resolveIdentity(
    {
      providerId,
      entityType: 'COMPETITION',
      externalId: target.providerCompetitionCode,
      observedName: target.providerCompetitionCode,
      scope: { provider: FOOTBALL_DATA_ORG },
      at: collectedAt,
    },
    await uow.findMappings(
      providerId,
      'COMPETITION',
      target.providerCompetitionCode,
    ),
    [],
  );
  if (competition.status !== 'RESOLVED') {
    await uow.enqueueResolution(competition.entry, artifactId);
    return report(null, 'COMPETITION_UNRESOLVED');
  }
  const competitionId = competition.internalId as CompetitionId;
  const competitionCode = await uow.competitionCode(competitionId);
  const seasonId = await uow.ensureSeason({
    competitionId,
    label: season,
    startsOn: toCivil(batch.season.startDate),
    endsOn: toCivil(batch.season.endDate),
  });

  const format = findSeasonFormat(competitionCode, season);

  // Stored state per stage (regular season for leagues; provider stages for cups).
  const stages = [...new Set(batch.observations.map((o) => o.stageCode))];
  const stateByStage = new Map<string, Map<string, StoredMatchState>>();
  for (const stage of stages) {
    stateByStage.set(
      stage,
      new Map(await uow.loadSeasonState(seasonId, stage)),
    );
  }

  // Teams: exact provider id mappings only; unresolved teams are queued with candidates.
  const teams = new Map<string, { name: string; firstAt: Instant }>();
  for (const o of batch.observations) {
    for (const t of [o.homeTeam, o.awayTeam]) {
      const known = teams.get(t.externalId);
      if (!known || o.kickoff.scheduledKickoffAt < known.firstAt) {
        teams.set(t.externalId, {
          name: t.name,
          firstAt: o.kickoff.scheduledKickoffAt,
        });
      }
    }
  }
  const evidence = new Map(
    proposeTeamCandidates(
      batch.observations.flatMap((o) =>
        o.result?.homeGoals != null && o.result.awayGoals != null
          ? [
              {
                kickoffAt: o.kickoff.scheduledKickoffAt,
                homeExternalId: o.homeTeam.externalId,
                awayExternalId: o.awayTeam.externalId,
                homeGoals: o.result.homeGoals,
                awayGoals: o.result.awayGoals,
              },
            ]
          : [],
      ),
      storedFinished(stateByStage),
      minAgreeingMatches,
    ).map((cand) => [cand.externalId, cand.teamId]),
  );
  const resolved = new Map<string, TeamId>();
  for (const [externalId, t] of [...teams.entries()].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    const r = resolveIdentity(
      {
        providerId,
        entityType: 'TEAM',
        externalId,
        observedName: t.name,
        scope: { competition: competitionCode, season },
        at: t.firstAt,
      },
      await uow.findMappings(providerId, 'TEAM', externalId),
      await uow.findAliasesByNormalizedName('TEAM', normalizeName(t.name)),
    );
    if (r.status === 'RESOLVED') {
      resolved.set(externalId, r.internalId as TeamId);
      continue;
    }
    const proposed = evidence.get(externalId);
    const candidates = [
      ...new Set([
        ...r.entry.candidates,
        ...(proposed ? [proposed as TeamId] : []),
      ]),
    ].sort();
    if (proposed) c.teamCandidatesProposed += 1;
    await uow.enqueueResolution({ ...r.entry, candidates }, artifactId);
    c.queuedTeams += 1;
  }
  for (const teamId of new Set(resolved.values())) {
    await uow.ensureAffiliation(teamId, seasonId);
  }

  for (const o of batch.observations) {
    const stage = format?.stages[o.stageCode];
    if (format && !stage) {
      // A declared season never guesses the format of an undeclared stage.
      anomalies.push({
        externalMatchId: o.externalMatchId,
        code: 'STAGE_NOT_IN_FORMAT',
        detail: o.stageCode,
      });
      continue;
    }
    const home = resolved.get(o.homeTeam.externalId);
    const away = resolved.get(o.awayTeam.externalId);
    if (!home || !away) {
      c.skippedUnresolvedTeams += 1;
      continue;
    }
    await applyObservation(uow, o, {
      providerId,
      seasonId,
      home,
      away,
      state: stateByStage.get(o.stageCode)!,
      artifactId,
      collectedAt,
      isNeutralVenue: stage?.isNeutralVenue ?? false,
      availability: format?.availability ?? 'OBSERVED',
      counters: c,
      anomalies,
    });
  }
  return report(
    competitionCode,
    // One unknown stage is enough: the calendar of a declared season is then unreliable.
    anomalies.some((a) => a.code === 'STAGE_NOT_IN_FORMAT')
      ? 'STAGE_NOT_IN_FORMAT'
      : null,
  );
}

function storedFinished(
  stateByStage: ReadonlyMap<string, ReadonlyMap<string, StoredMatchState>>,
): StoredFinished[] {
  const out: StoredFinished[] = [];
  for (const state of stateByStage.values()) {
    for (const [key, m] of state) {
      const r = m.latestResult?.facts;
      const s = m.latestSchedule?.facts;
      if (!r || !s || r.homeGoals === null || r.awayGoals === null) continue;
      if (s.kickoffPrecision !== 'EXACT_TIME') continue;
      const [homeTeamId, awayTeamId] = key.split('|');
      out.push({
        kickoffAt: s.scheduledKickoffAt,
        homeTeamId,
        awayTeamId,
        homeGoals: r.homeGoals,
        awayGoals: r.awayGoals,
      });
    }
  }
  return out;
}

async function applyObservation(
  uow: HistoryUnitOfWork,
  o: FixtureObservation,
  ctx: {
    providerId: ProviderId;
    seasonId: Parameters<HistoryUnitOfWork['createMatch']>[0]['seasonId'];
    home: TeamId;
    away: TeamId;
    state: Map<string, StoredMatchState>;
    artifactId: ArtifactId;
    collectedAt: Instant;
    isNeutralVenue: boolean;
    availability: SeasonAvailability;
    counters: {
      matchesCreated: number;
      scheduleVersions: number;
      resultVersions: number;
      estimatedResultVersions: number;
      eligibilityVersions: number;
      kickoffChanges: number;
      resultCorrections: number;
    };
    anomalies: SyncBatchReport['anomalies'][number][];
  },
): Promise<void> {
  const key = fixtureKey(ctx.home, ctx.away);
  let match = ctx.state.get(key);
  if (!match) {
    const matchId = await uow.createMatch({
      seasonId: ctx.seasonId,
      stageCode: o.stageCode,
      homeTeamId: ctx.home,
      awayTeamId: ctx.away,
    });
    ctx.counters.matchesCreated += 1;
    match = {
      matchId,
      latestSchedule: null,
      latestResult: null,
      latestEligibility: null,
      scheduleArtifacts: new Set(),
      resultArtifacts: new Set(),
      latestPrices: new Map(),
      snapshotArtifactKeys: new Set(),
    };
    ctx.state.set(key, match);
  }
  const linked = await uow.linkMatch({
    providerId: ctx.providerId,
    externalId: o.externalMatchId,
    matchId: match.matchId,
  });
  if (linked !== match.matchId) {
    // Never rewrite an existing link: report and leave both matches untouched.
    ctx.anomalies.push({
      externalMatchId: o.externalMatchId,
      code: 'MATCH_LINK_CONFLICT',
      detail: `Provider id already linked to ${linked}, natural key gives ${match.matchId}.`,
    });
    return;
  }
  const facts = scheduleFacts(o, ctx.isNeutralVenue);
  if (
    !match.scheduleArtifacts.has(ctx.artifactId) &&
    scheduleChanged(match.latestSchedule?.facts ?? null, facts)
  ) {
    const previous = match.latestSchedule?.facts;
    if (
      previous &&
      previous.kickoffPrecision === 'EXACT_TIME' &&
      previous.scheduledKickoffAt !== facts.scheduledKickoffAt
    ) {
      ctx.counters.kickoffChanges += 1;
    }
    const estimated =
      ctx.availability === 'RECONSTRUCTED' && match.latestSchedule === null;
    await uow.insertScheduleVersion({
      matchId: match.matchId,
      version: nextVersion(match.latestSchedule?.version ?? null),
      facts,
      availableAt: estimated
        ? estimateScheduleAvailableAt(facts.scheduledKickoffAt)
        : ctx.collectedAt,
      availabilityQuality: estimated ? 'ESTIMATED' : 'OBSERVED',
      sourceArtifactId: ctx.artifactId,
    });
    ctx.counters.scheduleVersions += 1;
  }
  if (!o.result || match.resultArtifacts.has(ctx.artifactId)) return;
  const resultFacts = {
    kind: o.result.kind,
    homeGoals: o.result.homeGoals,
    awayGoals: o.result.awayGoals,
  };
  if (!resultChanged(match.latestResult?.facts ?? null, resultFacts)) return;
  if (match.latestResult) {
    ctx.counters.resultCorrections += 1;
    ctx.anomalies.push({
      externalMatchId: o.externalMatchId,
      code: 'RESULT_DIFFERS_FROM_STORED',
      detail: `${match.latestResult.facts.homeGoals}-${match.latestResult.facts.awayGoals} -> ${resultFacts.homeGoals}-${resultFacts.awayGoals}`,
    });
  }
  const availability = resultAvailability(
    o,
    ctx.availability === 'RECONSTRUCTED' && match.latestResult === null,
    ctx.collectedAt,
  );
  const resultVersionId = await uow.insertResultVersion({
    matchId: match.matchId,
    version: nextVersion(match.latestResult?.version ?? null),
    facts: resultFacts,
    resultAvailableAt: availability.availableAt,
    resultAvailabilityQuality: availability.quality,
    sourceArtifactId: ctx.artifactId,
  });
  ctx.counters.resultVersions += 1;
  if (availability.quality === 'ESTIMATED') {
    ctx.counters.estimatedResultVersions += 1;
  }
  if (match.latestEligibility?.decidedBy === 'MANUAL') {
    ctx.anomalies.push({
      externalMatchId: o.externalMatchId,
      code: 'MANUAL_ELIGIBILITY_KEPT',
      detail: 'Result changed; manual eligibility decision left untouched.',
    });
    return;
  }
  await uow.insertEligibilityVersion({
    matchId: match.matchId,
    version: nextVersion(match.latestEligibility?.version ?? null),
    resultVersionId,
    decision: deriveEligibility({
      resultKind: resultFacts.kind,
      replacedByReplay: false,
    }),
  });
  ctx.counters.eligibilityVersions += 1;
}

/** Kickoff + 150 min for a reconstructed 90-minute match (spec 2); collection otherwise. */
function resultAvailability(
  o: FixtureObservation,
  reconstruct: boolean,
  collectedAt: Instant,
): { readonly availableAt: Instant; readonly quality: TimestampQuality } {
  if (reconstruct && o.result && !o.result.wentBeyondRegulation) {
    const estimate = estimateResultAvailableAt(
      o.kickoff,
      o.result.kind,
      o.status,
    );
    if (estimate.ok) {
      return {
        availableAt: estimate.value.availableAt,
        quality: estimate.value.availabilityQuality,
      };
    }
  }
  return { availableAt: collectedAt, quality: 'OBSERVED' };
}

/** Re-export for the CLI default stage of national leagues. */
export { REGULAR_SEASON_STAGE };
