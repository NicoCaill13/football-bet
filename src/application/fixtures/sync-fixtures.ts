import { FixtureObservation } from '../../domain/fixtures/fixture-observation';
import {
  resultChanged,
  scheduleChanged,
  ScheduleFacts,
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
  MatchId,
  ProviderId,
  SeasonId,
  TeamId,
} from '../../domain/shared/ids';
import { CivilDate, Instant } from '../../domain/shared/instant';
import { checkPublicationAdmissibility } from '../../domain/temporal/lock';
import { REGULAR_SEASON_STAGE } from '../history/history-reference';
import { resolveCompetition } from '../matches/resolve-competition';
import {
  findOrCreateMatch,
  recordMatchFacts,
} from '../matches/record-match-facts';
import { FixtureBatch, FixtureSource } from '../ports/fixture-source';
import {
  CollectionId,
  fixtureKey,
  HistoryStore,
  HistoryUnitOfWork,
  ReferenceSeed,
  StoredMatchState,
} from '../ports/history-store';
import {
  COMPETITION_CATALOG,
  isContextOnly,
  isForecastLeague,
} from '../../domain/competition/competition-catalog';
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

/**
 * How a source may write.
 * CALENDAR: the live reference of the engine; new facts append versions.
 * HISTORY: finished matches imported on request. A match already stored is linked and compared,
 * never written; matches are created only for CONTEXT_ONLY competitions, with an ESTIMATED
 * availability. The forecast competitions therefore keep exactly the same data.
 */
export type SyncPolicy = 'CALENDAR' | 'HISTORY';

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
  | 'SEASON_MISMATCH'
  | 'COMPETITION_UNRESOLVED'
  | 'SEASON_NOT_DECLARED'
  | 'STAGE_NOT_IN_FORMAT'
  | 'UNREADABLE_MATCH'
  | 'MATCH_LINK_CONFLICT'
  | 'KNOWN_MATCH_NOT_UPDATED';

/**
 * One is enough to make a calendar unreliable: the match concerned would keep its previous
 * schedule, and could be published after its real lock.
 */
const BLOCKING_ANOMALIES: ReadonlyMap<string, SyncFailure> = new Map([
  ['STAGE_NOT_IN_FORMAT', 'STAGE_NOT_IN_FORMAT'],
  ['INVALID_MATCH', 'UNREADABLE_MATCH'],
  ['INVALID_KICKOFF', 'UNREADABLE_MATCH'],
  ['UNKNOWN_STATUS', 'UNREADABLE_MATCH'],
  ['MATCH_LINK_CONFLICT', 'MATCH_LINK_CONFLICT'],
  ['KNOWN_MATCH_NOT_UPDATED', 'KNOWN_MATCH_NOT_UPDATED'],
]);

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
  /** HISTORY only: matches already stored, linked and compared without any write. */
  readonly matchesKept: number;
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
  matchesKept: 0,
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
  return batch.season === null ? 'NO_SEASON' : 'SEASON_MISMATCH';
}

/**
 * Every target is processed even after a failure and valid batches are kept, but the collection
 * is COMPLETED only when all of them are complete.
 */
export async function syncFixtures(deps: {
  readonly source: FixtureSource;
  readonly store: HistoryStore;
  /** Database clock: the freshness check before publication compares against the same one. */
  readonly now: () => Promise<Instant>;
  readonly targets: readonly SyncTarget[];
  /** Defaults to football-data.org. */
  readonly seed?: ReferenceSeed;
  /** Defaults to CALENDAR. */
  readonly policy?: SyncPolicy;
  /** Minimum exactly agreeing finished matches to propose a team candidate. */
  readonly minAgreeingMatches?: number;
}): Promise<SyncReport> {
  const { source, store, now } = deps;
  const minAgreeing = deps.minAgreeingMatches ?? MIN_AGREEING_MATCHES;
  const seed = deps.seed ?? FOOTBALL_DATA_ORG_SEED;
  const providerId = await store.seedReference(seed);
  const collectionId = await store.openCollection({
    providerId,
    toolVersion: source.toolVersion,
    startedAt: await now(),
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
      const collectedAt = await now();
      batches.push(
        await store.inTransaction((uow) =>
          applyBatch(uow, batch, {
            target,
            providerId,
            providerCode: seed.provider.code,
            policy: deps.policy ?? 'CALENDAR',
            collectionId,
            collectedAt,
            minAgreeingMatches: minAgreeing,
          }),
        ),
      );
    }
    status = batches.some((b) => b.failure !== null) ? 'FAILED' : 'COMPLETED';
    await store.closeCollection(collectionId, status, await now());
  } catch (error) {
    await store.closeCollection(collectionId, 'FAILED', await now());
    throw error;
  }
  return { collectionId, toolVersion: source.toolVersion, status, batches };
}

type Anomalies = {
  readonly externalMatchId: string | null;
  readonly code: string;
  readonly detail: string;
}[];

interface BatchContext {
  readonly target: SyncTarget;
  readonly providerId: ProviderId;
  readonly providerCode: string;
  readonly policy: SyncPolicy;
  readonly collectionId: CollectionId;
  readonly collectedAt: Instant;
  readonly minAgreeingMatches: number;
}

async function applyBatch(
  uow: HistoryUnitOfWork,
  batch: FixtureBatch,
  ctx: BatchContext,
): Promise<SyncBatchReport> {
  if (
    batch.httpStatus !== 200 ||
    batch.season?.startYear !== ctx.target.seasonStartYear
  )
    return unusableBatch(batch, ctx.target);
  const { target, providerId, collectionId, collectedAt } = ctx;
  const anomalies = [...batch.anomalies];
  const c = { ...NO_COUNTS };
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
    ...batchFacts(batch, target),
    failure,
    sha256: batch.sha256,
    artifactIsNew: isNew,
    competitionCode,
    season,
    ...c,
    anomalies,
  });

  const competition = await resolveCompetition(uow, {
    provider: { id: providerId, code: ctx.providerCode },
    externalId: target.providerCompetitionCode,
    at: collectedAt,
    artifactId,
  });
  if (!competition) return report(null, 'COMPETITION_UNRESOLVED');
  const format = findSeasonFormat(competition.code, season);
  if (!format && !isForecastLeague(competition.code)) {
    // Without its format, a cup would accept any round and lose its neutral final in silence.
    anomalies.push({
      externalMatchId: null,
      code: 'SEASON_NOT_DECLARED',
      detail: `${competition.code} ${season}: declare it in season-format.ts.`,
    });
    return report(competition.code, 'SEASON_NOT_DECLARED');
  }
  const seasonId = await uow.ensureSeason({
    competitionId: competition.id,
    label: season,
    startsOn: toCivil(batch.season.startDate),
    endsOn: toCivil(batch.season.endDate),
  });
  const history = ctx.policy === 'HISTORY';
  // Play-offs and other undeclared rounds are left out before the clubs are read: their clubs
  // from another division must be neither queued nor affiliated to this one.
  const observations = history
    ? batch.observations.filter((o) => {
        const imported = format
          ? format.stages[o.stageCode] !== undefined
          : o.stageCode === REGULAR_SEASON_STAGE;
        if (!imported)
          anomalies.push({
            externalMatchId: o.externalMatchId,
            code: 'STAGE_NOT_IMPORTED',
            detail: o.stageCode,
          });
        return imported;
      })
    : batch.observations;
  // Stored state per stage (regular season for leagues; provider stages for cups).
  const stages = [...new Set(observations.map((o) => o.stageCode))];
  const stateByStage = new Map<string, Map<string, StoredMatchState>>();
  for (const stage of stages) {
    stateByStage.set(
      stage,
      new Map(await uow.loadSeasonState(seasonId, stage)),
    );
  }
  const teams = await resolveTeams(uow, observations, {
    providerId,
    artifactId,
    scope: { competition: competition.code, season },
    stored: storedFinished(stateByStage),
    minAgreeingMatches: ctx.minAgreeingMatches,
  });
  c.queuedTeams = teams.queued;
  c.teamCandidatesProposed = teams.candidatesProposed;
  for (const teamId of new Set(teams.resolved.values())) {
    await uow.ensureAffiliation(teamId, seasonId);
  }

  const synced = new Set<MatchId>();
  const fixtures = new Set<string>();
  for (const o of observations) {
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
    const home = teams.resolved.get(o.homeTeam.externalId);
    const away = teams.resolved.get(o.awayTeam.externalId);
    if (!home || !away) {
      c.skippedUnresolvedTeams += 1;
      continue;
    }
    if (history) {
      const key = `${o.stageCode}|${fixtureKey(home, away)}`;
      const known = stateByStage.get(o.stageCode)!.get(fixtureKey(home, away));
      const refusal = fixtures.has(key)
        ? 'DUPLICATE_FIXTURE'
        : !known && !isContextOnly(competition.code)
          ? 'MATCH_NOT_IN_DATABASE'
          : null;
      fixtures.add(key);
      if (refusal) {
        anomalies.push({
          externalMatchId: o.externalMatchId,
          code: refusal,
          detail: `${o.homeTeam.name} - ${o.awayTeam.name}`,
        });
        continue;
      }
      if (known) {
        c.matchesKept += 1;
        await compareKnownMatch(uow, o, known, { providerId, anomalies });
        continue;
      }
    }
    const matchId = await applyObservation(uow, o, {
      providerId,
      seasonId,
      home,
      away,
      state: stateByStage.get(o.stageCode)!,
      artifactId,
      collectedAt,
      isNeutralVenue: stage?.isNeutralVenue ?? false,
      availability: history
        ? 'RECONSTRUCTED'
        : (format?.availability ?? 'OBSERVED'),
      counters: c,
      anomalies,
    });
    if (matchId) synced.add(matchId);
  }
  if (!history)
    anomalies.push(
      ...(await outdatedMatches(uow, { seasonId, synced, at: collectedAt })),
    );
  const blocking = anomalies.find((a) => BLOCKING_ANOMALIES.has(a.code));
  return report(
    competition.code,
    blocking ? BLOCKING_ANOMALIES.get(blocking.code)! : null,
  );
}

/** Known matches that could still be published, on a schedule the response did not confirm. */
async function outdatedMatches(
  uow: HistoryUnitOfWork,
  input: {
    readonly seasonId: SeasonId;
    readonly synced: ReadonlySet<MatchId>;
    readonly at: Instant;
  },
): Promise<Anomalies> {
  const upcoming = await uow.upcomingSchedules(input.seasonId, input.at);
  return upcoming
    .filter(
      (m) =>
        !input.synced.has(m.matchId) &&
        checkPublicationAdmissibility(m.facts, input.at).ok,
    )
    .map((m) => ({
      externalMatchId: null,
      code: 'KNOWN_MATCH_NOT_UPDATED',
      detail: `${m.homeTeam} - ${m.awayTeam}, ${new Date(m.facts.scheduledKickoffAt).toISOString()}`,
    }));
}

const batchFacts = (batch: FixtureBatch, target: SyncTarget) => ({
  target,
  requestPath: batch.requestPath,
  httpStatus: batch.httpStatus,
  observations: batch.observations.length,
});

/** Report of a response without the requested season: nothing is written. */
function unusableBatch(
  batch: FixtureBatch,
  target: SyncTarget,
): SyncBatchReport {
  const failure = unusableBatchFailure(batch);
  const anomalies: Anomalies = [...batch.anomalies];
  if (!anomalies.some((a) => a.code === failure))
    anomalies.push({
      externalMatchId: null,
      code: failure,
      detail:
        failure === 'SEASON_MISMATCH'
          ? `received ${batch.season?.startYear}`
          : String(batch.httpStatus),
    });
  return {
    ...batchFacts(batch, target),
    failure,
    sha256: batch.httpStatus === 200 ? batch.sha256 : null,
    artifactIsNew: false,
    competitionCode: null,
    season: null,
    ...NO_COUNTS,
    anomalies,
  };
}

/** Teams by exact provider id mappings only; unresolved teams are queued with candidates. */
async function resolveTeams(
  uow: HistoryUnitOfWork,
  observations: readonly FixtureObservation[],
  ctx: {
    readonly providerId: ProviderId;
    readonly artifactId: ArtifactId;
    readonly scope: Readonly<Record<string, string>>;
    readonly stored: readonly StoredFinished[];
    readonly minAgreeingMatches: number;
  },
): Promise<{
  readonly resolved: ReadonlyMap<string, TeamId>;
  readonly queued: number;
  readonly candidatesProposed: number;
}> {
  let queued = 0;
  let candidatesProposed = 0;
  const teams = new Map<string, { name: string; firstAt: Instant }>();
  for (const o of observations) {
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
      observations.flatMap((o) =>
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
      ctx.stored,
      ctx.minAgreeingMatches,
    ).map((cand) => [cand.externalId, cand.teamId]),
  );
  const resolved = new Map<string, TeamId>();
  for (const [externalId, t] of [...teams.entries()].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    const r = resolveIdentity(
      {
        providerId: ctx.providerId,
        entityType: 'TEAM',
        externalId,
        observedName: t.name,
        scope: ctx.scope,
        at: t.firstAt,
      },
      await uow.findMappings(ctx.providerId, 'TEAM', externalId),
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
    if (proposed) candidatesProposed += 1;
    await uow.enqueueResolution({ ...r.entry, candidates }, ctx.artifactId);
    queued += 1;
  }
  return { resolved, queued, candidatesProposed };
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

/** Links a stored match to the provider and reports a different result. Its facts stay as is. */
async function compareKnownMatch(
  uow: HistoryUnitOfWork,
  o: FixtureObservation,
  known: StoredMatchState,
  ctx: { readonly providerId: ProviderId; readonly anomalies: Anomalies },
): Promise<void> {
  const report = (code: string, detail: string) =>
    ctx.anomalies.push({ externalMatchId: o.externalMatchId, code, detail });
  const linked = await uow.linkMatch({
    providerId: ctx.providerId,
    externalId: o.externalMatchId,
    matchId: known.matchId,
  });
  if (linked !== known.matchId) {
    report(
      'MATCH_LINK_CONFLICT',
      `Provider id already linked to ${linked}, natural key gives ${known.matchId}.`,
    );
    return;
  }
  const stored = known.latestResult?.facts;
  if (stored && o.result && resultChanged(stored, o.result))
    report(
      'RESULT_DISAGREES',
      `${o.homeTeam.name} - ${o.awayTeam.name}: stored ${stored.kind} ${stored.homeGoals}-${stored.awayGoals}, provider ${o.result.kind} ${o.result.homeGoals}-${o.result.awayGoals}`,
    );
}

/** Returns the match when its stored schedule is now the observed one, null otherwise. */
async function applyObservation(
  uow: HistoryUnitOfWork,
  o: FixtureObservation,
  ctx: {
    providerId: ProviderId;
    seasonId: SeasonId;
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
): Promise<MatchId | null> {
  const { match, created } = await findOrCreateMatch(uow, ctx.state, {
    seasonId: ctx.seasonId,
    stageCode: o.stageCode,
    homeTeamId: ctx.home,
    awayTeamId: ctx.away,
  });
  if (created) ctx.counters.matchesCreated += 1;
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
    return null;
  }
  const schedule = scheduleFacts(o, ctx.isNeutralVenue);
  const outcome = await recordMatchFacts(uow, {
    match,
    facts: {
      schedule,
      result: o.result && {
        facts: {
          kind: o.result.kind,
          homeGoals: o.result.homeGoals,
          awayGoals: o.result.awayGoals,
        },
        wentBeyondRegulation: o.result.wentBeyondRegulation,
      },
    },
    artifactId: ctx.artifactId,
    collectedAt: ctx.collectedAt,
    reconstructed: ctx.availability === 'RECONSTRUCTED',
  });
  const c = ctx.counters;
  if (outcome.scheduleWritten) c.scheduleVersions += 1;
  if (outcome.kickoffChanged) c.kickoffChanges += 1;
  if (outcome.resultWritten) c.resultVersions += 1;
  if (outcome.resultWritten === 'ESTIMATED') c.estimatedResultVersions += 1;
  if (outcome.resultCorrected) c.resultCorrections += 1;
  if (outcome.eligibilityWritten) c.eligibilityVersions += 1;
  ctx.anomalies.push(
    ...outcome.notes.map((n) => ({ externalMatchId: o.externalMatchId, ...n })),
  );
  // A response already used for this match never writes a second version: after a change and a
  // return to the same bytes, the stored schedule is not the observed one.
  const current = outcome.scheduleWritten
    ? schedule
    : (match.latestSchedule?.facts ?? null);
  return scheduleChanged(current, schedule) ? null : match.matchId;
}
