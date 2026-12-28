import {
  MatchScheduleVersion,
  Prisma,
  PrismaClient,
} from '.prisma/engine-client';
import { FOOTBALL_DATA_CO_UK } from '../../application/history/history-reference';
import {
  CollectionId,
  CoverageFacts,
  HistoryStore,
  HistoryUnitOfWork,
  ReferenceSeed,
  snapshotKey,
  StoredMatchState,
  UpcomingSchedule,
  fixtureKey,
} from '../../application/ports/history-store';
import { EligibilityDecision } from '../../domain/eligibility/eligibility';
import {
  MarketCode,
  OperatorCode,
  OutcomeCode,
  PricePhase,
} from '../../domain/history/history-row';
import { SeasonLabel } from '../../domain/history/season';
import {
  Prices,
  ResultFacts,
  ScheduleFacts,
} from '../../domain/history/versioning';
import {
  AliasEntry,
  EntityType,
  ProviderMapping,
  ResolutionQueueEntry,
} from '../../domain/identity/identity-resolution';
import {
  ArtifactId,
  CompetitionId,
  InternalEntityId,
  MappingId,
  MatchId,
  ProviderId,
  SeasonId,
  TeamId,
} from '../../domain/shared/ids';
import {
  CivilDate,
  Instant,
  instantFromEpochMs,
} from '../../domain/shared/instant';
import { TimestampQuality } from '../../domain/temporal/availability';

type Tx = Prisma.TransactionClient;

/** Provider mappings seeded or resolved for exact provider codes / names hold for all time. */
export const OPEN_VALIDITY_START = new Date(0);

const toDate = (i: Instant): Date => new Date(i);
const toInstant = (d: Date): Instant => instantFromEpochMs(d.getTime());
const civilToDate = (d: CivilDate): Date =>
  new Date(Date.UTC(d.year, d.month - 1, d.day));

/** Large files hold thousands of rows; each file is still one atomic transaction. */
const FILE_TRANSACTION_TIMEOUT_MS = 10 * 60_000;

export class PrismaHistoryStore implements HistoryStore {
  constructor(private readonly prisma: PrismaClient) {}

  async seedReference(seed: ReferenceSeed): Promise<ProviderId> {
    return this.prisma.$transaction(async (tx) => {
      const provider = await tx.provider.upsert({
        where: { code: seed.provider.code },
        create: seed.provider,
        update: {},
      });
      for (const c of seed.competitions) {
        await tx.competition.upsert({
          where: { code: c.code },
          create: c,
          update: {},
        });
      }
      for (const o of seed.operators) {
        await tx.marketOperator.upsert({
          where: { code: o.code },
          create: o,
          update: {},
        });
      }
      for (const [externalId, code] of Object.entries(
        seed.competitionMappings,
      )) {
        const competition = await tx.competition.findUniqueOrThrow({
          where: { code },
        });
        const existing = await tx.providerEntityMapping.findFirst({
          where: {
            providerId: provider.id,
            entityType: 'COMPETITION',
            externalId,
          },
        });
        if (existing === null) {
          await tx.providerEntityMapping.create({
            data: {
              providerId: provider.id,
              entityType: 'COMPETITION',
              externalId,
              competitionId: competition.id,
              validFrom: OPEN_VALIDITY_START,
              origin: 'SEED',
              note: 'Provider division code (configuration seed).',
            },
          });
        } else if (existing.competitionId !== competition.id) {
          throw new Error(
            `Seed conflict: ${externalId} is already mapped to another competition.`,
          );
        }
      }
      return provider.id as ProviderId;
    });
  }

  async openCollection(input: {
    providerId: ProviderId;
    toolVersion: string;
    startedAt: Instant;
    kind?: 'LOCAL_FILE_IMPORT' | 'API_SYNC';
  }): Promise<CollectionId> {
    const c = await this.prisma.sourceCollection.create({
      data: {
        providerId: input.providerId,
        kind: input.kind ?? 'LOCAL_FILE_IMPORT',
        status: 'RUNNING',
        toolVersion: input.toolVersion,
        startedAt: toDate(input.startedAt),
      },
    });
    return c.id as CollectionId;
  }

  async closeCollection(
    collectionId: CollectionId,
    status: 'COMPLETED' | 'FAILED',
    completedAt: Instant,
  ): Promise<void> {
    await this.prisma.sourceCollection.update({
      where: { id: collectionId },
      data: { status, completedAt: toDate(completedAt) },
    });
  }

  inTransaction<T>(work: (uow: HistoryUnitOfWork) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(
      (tx) => work(new PrismaHistoryUnitOfWork(tx)),
      {
        timeout: FILE_TRANSACTION_TIMEOUT_MS,
        maxWait: 30_000,
      },
    );
  }

  async readCoverageFacts(): Promise<readonly CoverageFacts[]> {
    const base = await this.prisma.$queryRaw<
      {
        competition: string;
        season: string;
        matches: bigint;
        with_result: bigint;
        exact_time: bigint;
      }[]
    >`
      WITH latest_schedule AS (
        SELECT DISTINCT ON ("matchId") "matchId", "kickoffPrecision"
        FROM "MatchScheduleVersion" ORDER BY "matchId", "version" DESC
      )
      SELECT c."code" AS competition, s."label" AS season,
             COUNT(m."id") AS matches,
             COUNT(m."id") FILTER (WHERE EXISTS (
               SELECT 1 FROM "MatchResultVersion" r WHERE r."matchId" = m."id")) AS with_result,
             COUNT(m."id") FILTER (WHERE ls."kickoffPrecision" = 'EXACT_TIME') AS exact_time
      FROM "Season" s
      JOIN "Competition" c ON c."id" = s."competitionId"
      LEFT JOIN "Match" m ON m."seasonId" = s."id"
      LEFT JOIN latest_schedule ls ON ls."matchId" = m."id"
      GROUP BY c."code", s."label"`;
    const odds = await this.prisma.$queryRaw<
      {
        competition: string;
        season: string;
        operator: string;
        market: string;
        phase: string;
        matches: bigint;
      }[]
    >`
      SELECT c."code" AS competition, s."label" AS season, o."code" AS operator,
             ms."market"::text AS market, ms."declaredPhase"::text AS phase,
             COUNT(DISTINCT ms."matchId") AS matches
      FROM "MarketSnapshot" ms
      JOIN "MarketOperator" o ON o."id" = ms."operatorId"
      JOIN "Match" m ON m."id" = ms."matchId"
      JOIN "Season" s ON s."id" = m."seasonId"
      JOIN "Competition" c ON c."id" = s."competitionId"
      JOIN "SourceArtifact" a ON a."id" = ms."sourceArtifactId"
      JOIN "Provider" p ON p."id" = a."providerId"
      WHERE p."code" = ${FOOTBALL_DATA_CO_UK}
      GROUP BY 1, 2, 3, 4, 5`;
    return base.map((b) => ({
      competitionCode: b.competition,
      seasonLabel: b.season,
      matches: Number(b.matches),
      matchesWithResult: Number(b.with_result),
      matchesWithExactTime: Number(b.exact_time),
      oddsMatches: Object.fromEntries(
        odds
          .filter(
            (o) => o.competition === b.competition && o.season === b.season,
          )
          .map((o) => [
            snapshotKey(
              o.operator as OperatorCode,
              o.market as MarketCode,
              o.phase as PricePhase,
            ),
            Number(o.matches),
          ]),
      ),
    }));
  }

  async countPendingResolutions(): Promise<Readonly<Record<string, number>>> {
    const rows = await this.prisma.identityResolutionQueue.groupBy({
      by: ['entityType'],
      where: { status: 'PENDING' },
      _count: { _all: true },
    });
    return Object.fromEntries(rows.map((r) => [r.entityType, r._count._all]));
  }
}

class PrismaHistoryUnitOfWork implements HistoryUnitOfWork {
  private operatorIds: Map<string, string> | null = null;

  constructor(private readonly tx: Tx) {}

  async recordArtifact(input: {
    providerId: ProviderId;
    collectionId: CollectionId;
    sha256: string;
    byteSize: number;
    mediaType: string;
    originalName: string;
    collectedAt: Instant;
  }): Promise<{ artifactId: ArtifactId; isNew: boolean }> {
    const existing = await this.tx.sourceArtifact.findUnique({
      where: { sha256: input.sha256 },
    });
    if (existing === null) {
      const created = await this.tx.sourceArtifact.create({
        data: {
          sha256: input.sha256,
          providerId: input.providerId,
          mediaType: input.mediaType,
          byteSize: input.byteSize,
          collectedAt: toDate(input.collectedAt),
          collections: {
            create: {
              collectionId: input.collectionId,
              collectedAt: toDate(input.collectedAt),
              originalName: input.originalName,
            },
          },
        },
      });
      return { artifactId: created.id as ArtifactId, isNew: true };
    }
    if (existing.providerId !== input.providerId) {
      throw new Error('Artifact already recorded for another provider.');
    }
    const link = await this.tx.sourceArtifactCollection.findUnique({
      where: {
        collectionId_artifactId: {
          collectionId: input.collectionId,
          artifactId: existing.id,
        },
      },
    });
    if (link === null) {
      await this.tx.sourceArtifactCollection.create({
        data: {
          collectionId: input.collectionId,
          artifactId: existing.id,
          collectedAt: toDate(input.collectedAt),
          originalName: input.originalName,
        },
      });
    }
    return { artifactId: existing.id as ArtifactId, isNew: false };
  }

  async findMappings(
    providerId: ProviderId,
    entityType: EntityType,
    externalId: string,
  ): Promise<readonly ProviderMapping[]> {
    const rows = await this.tx.providerEntityMapping.findMany({
      where: { providerId, entityType, externalId },
    });
    return rows.map((m) => ({
      id: m.id as MappingId,
      providerId: m.providerId as ProviderId,
      entityType: m.entityType,
      externalId: m.externalId,
      internalId: (m.teamId ??
        m.competitionId ??
        m.seasonId ??
        m.matchId) as InternalEntityId,
      validFrom: toInstant(m.validFrom),
      validTo: m.validTo === null ? null : toInstant(m.validTo),
    }));
  }

  async findAliasesByNormalizedName(
    entityType: EntityType,
    normalizedName: string,
  ): Promise<readonly AliasEntry[]> {
    if (entityType === 'TEAM') {
      const rows = await this.tx.teamAlias.findMany({
        where: { normalizedAlias: normalizedName },
      });
      return rows.map((a) => ({
        entityType,
        internalId: a.teamId as TeamId,
        normalizedAlias: a.normalizedAlias,
      }));
    }
    if (entityType === 'COMPETITION') {
      const rows = await this.tx.competitionAlias.findMany({
        where: { normalizedAlias: normalizedName },
      });
      return rows.map((a) => ({
        entityType,
        internalId: a.competitionId as CompetitionId,
        normalizedAlias: a.normalizedAlias,
      }));
    }
    return [];
  }

  async enqueueResolution(
    entry: ResolutionQueueEntry,
    sourceArtifactId: ArtifactId,
  ): Promise<void> {
    // Idempotent: an existing entry (pending, resolved or rejected) is never overwritten.
    await this.tx.identityResolutionQueue.upsert({
      where: {
        providerId_entityType_externalId_scopeKey: {
          providerId: entry.providerId,
          entityType: entry.entityType,
          externalId: entry.externalId,
          scopeKey: entry.scopeKey,
        },
      },
      create: {
        providerId: entry.providerId,
        entityType: entry.entityType,
        externalId: entry.externalId,
        scopeKey: entry.scopeKey,
        observedName: entry.observedName,
        candidates: [...entry.candidates],
        sourceArtifactId,
        status: 'PENDING',
      },
      update: {},
    });
  }

  async competitionCode(competitionId: CompetitionId): Promise<string> {
    const c = await this.tx.competition.findUniqueOrThrow({
      where: { id: competitionId },
      select: { code: true },
    });
    return c.code;
  }

  async ensureSeason(input: {
    competitionId: CompetitionId;
    label: SeasonLabel;
    startsOn: CivilDate;
    endsOn: CivilDate;
  }): Promise<SeasonId> {
    const startsOn = civilToDate(input.startsOn);
    const endsOn = civilToDate(input.endsOn);
    const existing = await this.tx.season.findUnique({
      where: {
        competitionId_label: {
          competitionId: input.competitionId,
          label: input.label,
        },
      },
    });
    if (existing === null) {
      const created = await this.tx.season.create({
        data: {
          competitionId: input.competitionId,
          label: input.label,
          startsOn,
          endsOn,
        },
      });
      return created.id as SeasonId;
    }
    // Operational, audited state: the observed date range only ever widens.
    const widenedStart =
      startsOn < existing.startsOn ? startsOn : existing.startsOn;
    const widenedEnd = endsOn > existing.endsOn ? endsOn : existing.endsOn;
    if (
      widenedStart.getTime() !== existing.startsOn.getTime() ||
      widenedEnd.getTime() !== existing.endsOn.getTime()
    ) {
      await this.tx.season.update({
        where: { id: existing.id },
        data: { startsOn: widenedStart, endsOn: widenedEnd },
      });
    }
    return existing.id as SeasonId;
  }

  async ensureAffiliation(teamId: TeamId, seasonId: SeasonId): Promise<void> {
    await this.tx.teamAffiliation.upsert({
      where: { teamId_seasonId: { teamId, seasonId } },
      create: { teamId, seasonId },
      update: {},
    });
  }

  async loadSeasonState(
    seasonId: SeasonId,
    stageCode: string,
  ): Promise<ReadonlyMap<string, StoredMatchState>> {
    const matches = await this.tx.match.findMany({
      where: { seasonId, stageCode, replaySequence: 0 },
      include: {
        scheduleVersions: { orderBy: { version: 'asc' } },
        resultVersions: { orderBy: { version: 'asc' } },
        eligibilityVersions: {
          orderBy: { version: 'asc' },
          select: { version: true, decidedBy: true },
        },
        // Only the CSV import compares prices: another provider must not look like a change.
        marketSnapshots: {
          where: {
            sourceArtifact: { provider: { code: FOOTBALL_DATA_CO_UK } },
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          include: { operator: { select: { code: true } }, prices: true },
        },
      },
    });
    const state = new Map<string, StoredMatchState>();
    for (const m of matches) {
      const schedule = last(m.scheduleVersions);
      const result = last(m.resultVersions);
      const eligibility = last(m.eligibilityVersions);
      const latestPrices = new Map<string, Prices>();
      const snapshotArtifactKeys = new Set<string>();
      for (const s of m.marketSnapshots) {
        const key = snapshotKey(
          s.operator.code as OperatorCode,
          s.market as MarketCode,
          s.declaredPhase as PricePhase,
        );
        latestPrices.set(
          key,
          Object.fromEntries(
            s.prices.map((p) => [
              p.outcome as OutcomeCode,
              normalizeDecimal(p.decimalOdds),
            ]),
          ),
        );
        snapshotArtifactKeys.add(`${s.sourceArtifactId}|${key}`);
      }
      state.set(fixtureKey(m.homeTeamId as TeamId, m.awayTeamId as TeamId), {
        matchId: m.id as MatchId,
        latestSchedule: schedule
          ? {
              version: schedule.version,
              facts: toScheduleFacts(schedule),
            }
          : null,
        latestResult: result
          ? {
              version: result.version,
              facts: {
                kind: result.kind,
                homeGoals: result.homeGoals,
                awayGoals: result.awayGoals,
              },
            }
          : null,
        latestEligibility: eligibility ?? null,
        scheduleArtifacts: new Set(
          m.scheduleVersions.map((v) => v.sourceArtifactId),
        ),
        resultArtifacts: new Set(
          m.resultVersions.map((v) => v.sourceArtifactId),
        ),
        latestPrices,
        snapshotArtifactKeys,
      });
    }
    return state;
  }

  async upcomingSchedules(
    seasonId: SeasonId,
    after: Instant,
  ): Promise<readonly UpcomingSchedule[]> {
    const matches = await this.tx.match.findMany({
      where: { seasonId },
      select: {
        id: true,
        homeTeam: { select: { name: true } },
        awayTeam: { select: { name: true } },
        scheduleVersions: { orderBy: { version: 'desc' }, take: 1 },
      },
    });
    return matches.flatMap((m) => {
      const [latest] = m.scheduleVersions;
      return latest && toInstant(latest.scheduledKickoffAt) > after
        ? [
            {
              matchId: m.id as MatchId,
              homeTeam: m.homeTeam.name,
              awayTeam: m.awayTeam.name,
              facts: toScheduleFacts(latest),
            },
          ]
        : [];
    });
  }

  async createMatch(input: {
    seasonId: SeasonId;
    stageCode: string;
    homeTeamId: TeamId;
    awayTeamId: TeamId;
  }): Promise<MatchId> {
    const m = await this.tx.match.create({ data: input });
    return m.id as MatchId;
  }

  async linkMatch(input: {
    providerId: ProviderId;
    externalId: string;
    matchId: MatchId;
  }): Promise<MatchId> {
    const existing = await this.tx.providerEntityMapping.findFirst({
      where: {
        providerId: input.providerId,
        entityType: 'MATCH',
        externalId: input.externalId,
      },
      orderBy: { validFrom: 'asc' },
      select: { matchId: true },
    });
    if (existing?.matchId) return existing.matchId as MatchId;
    await this.tx.providerEntityMapping.create({
      data: {
        providerId: input.providerId,
        entityType: 'MATCH',
        externalId: input.externalId,
        matchId: input.matchId,
        validFrom: OPEN_VALIDITY_START,
        origin: 'SEED',
        note: 'Linked by natural key (season, stage, resolved teams).',
      },
    });
    return input.matchId;
  }

  async insertScheduleVersion(input: {
    matchId: MatchId;
    version: number;
    facts: ScheduleFacts;
    availableAt: Instant;
    availabilityQuality: TimestampQuality;
    sourceArtifactId: ArtifactId;
  }): Promise<void> {
    await this.tx.matchScheduleVersion.create({
      data: {
        matchId: input.matchId,
        version: input.version,
        scheduledKickoffAt: toDate(input.facts.scheduledKickoffAt),
        kickoffPrecision: input.facts.kickoffPrecision,
        status: input.facts.status,
        isConfirmed: input.facts.isConfirmed,
        isNeutralVenue: input.facts.isNeutralVenue,
        availableAt: toDate(input.availableAt),
        availabilityQuality: input.availabilityQuality,
        sourceArtifactId: input.sourceArtifactId,
      },
    });
  }

  async insertResultVersion(input: {
    matchId: MatchId;
    version: number;
    facts: ResultFacts;
    resultAvailableAt: Instant;
    resultAvailabilityQuality: TimestampQuality;
    sourceArtifactId: ArtifactId;
  }): Promise<string> {
    const r = await this.tx.matchResultVersion.create({
      data: {
        matchId: input.matchId,
        version: input.version,
        kind: input.facts.kind,
        homeGoals: input.facts.homeGoals,
        awayGoals: input.facts.awayGoals,
        resultAvailableAt: toDate(input.resultAvailableAt),
        resultAvailabilityQuality: input.resultAvailabilityQuality,
        sourceArtifactId: input.sourceArtifactId,
      },
    });
    return r.id;
  }

  async insertEligibilityVersion(input: {
    matchId: MatchId;
    version: number;
    resultVersionId: string;
    decision: EligibilityDecision;
  }): Promise<void> {
    const d = input.decision;
    await this.tx.matchEligibilityVersion.create({
      data: {
        matchId: input.matchId,
        version: input.version,
        resultVersionId: input.resultVersionId,
        eligibleForRating: d.eligibleForRating,
        eligibleForGoalModel: d.eligibleForGoalModel,
        eligibleForXgModel: d.eligibleForXgModel,
        eligibleForEvaluation: d.eligibleForEvaluation,
        reason: d.reason,
        decidedBy: d.decidedBy,
        ruleVersion: d.ruleVersion,
        note: d.note,
      },
    });
  }

  async insertSnapshot(input: {
    matchId: MatchId;
    operator: OperatorCode;
    market: MarketCode;
    phase: PricePhase;
    sourceArtifactId: ArtifactId;
    prices: Prices;
  }): Promise<void> {
    await this.tx.marketSnapshot.create({
      data: {
        matchId: input.matchId,
        operatorId: await this.operatorId(input.operator),
        market: input.market,
        declaredPhase: input.phase,
        // CSV odds columns are grouped by the provider, never a timestamped observation.
        simultaneity: 'PROVIDER_GROUPED',
        quotedAt: null,
        sourceArtifactId: input.sourceArtifactId,
        prices: {
          create: Object.entries(input.prices).map(([outcome, odds]) => ({
            outcome: outcome as OutcomeCode,
            decimalOdds: new Prisma.Decimal(odds as string),
          })),
        },
      },
    });
  }

  private async operatorId(code: OperatorCode): Promise<string> {
    if (this.operatorIds === null) {
      const rows = await this.tx.marketOperator.findMany({
        select: { id: true, code: true },
      });
      this.operatorIds = new Map(rows.map((r) => [r.code, r.id]));
    }
    const id = this.operatorIds.get(code);
    if (id === undefined) {
      throw new Error(`Unknown market operator ${code}.`);
    }
    return id;
  }
}

const toScheduleFacts = (v: MatchScheduleVersion): ScheduleFacts => ({
  scheduledKickoffAt: toInstant(v.scheduledKickoffAt),
  kickoffPrecision: v.kickoffPrecision,
  status: v.status,
  isConfirmed: v.isConfirmed,
  isNeutralVenue: v.isNeutralVenue,
});

/** Same normalization as domain/history/odds: no trailing zeros ("1.50" -> "1.5"). */
function normalizeDecimal(value: Prisma.Decimal): string {
  return value.toFixed();
}

function last<T>(items: readonly T[]): T | undefined {
  return items[items.length - 1];
}
