import { randomUUID } from 'node:crypto';
import { Prisma, PrismaClient } from '.prisma/engine-client';
import { FOOTBALL_DATA_CO_UK } from '../../application/history/history-reference';
import {
  LeagueDataSource,
  LeagueDataset,
} from '../../application/ports/league-data-source';
import {
  MarketDataSource,
  MarketQuote,
} from '../../application/ports/market-data-source';
import {
  ManifestRecord,
  PredictionModel,
  PredictionRecord,
  PredictionStore,
} from '../../application/ports/prediction-store';
import { LeagueMatchRecord } from '../../domain/model/information-set';
import { instantFromEpochMs } from '../../domain/shared/instant';

const ms = (d: Date) => instantFromEpochMs(d.getTime());

/** Reads the latest version of each history row for one league (read-only). */
export class PrismaLeagueDataSource implements LeagueDataSource {
  constructor(private readonly prisma: PrismaClient) {}

  async loadLeague(
    competitionCode: string,
    seasons?: readonly string[],
  ): Promise<LeagueDataset> {
    const latest = { orderBy: { version: 'desc' as const }, take: 1 };
    const matches = await this.prisma.match.findMany({
      where: {
        season: {
          competition: { code: competitionCode },
          ...(seasons ? { label: { in: [...seasons] } } : {}),
        },
      },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        homeTeamId: true,
        awayTeamId: true,
        season: { select: { label: true } },
        scheduleVersions: {
          ...latest,
          include: {
            sourceArtifact: {
              select: { id: true, sha256: true, collectedAt: true },
            },
          },
        },
        resultVersions: {
          ...latest,
          include: {
            sourceArtifact: {
              select: { id: true, sha256: true, collectedAt: true },
            },
          },
        },
        eligibilityVersions: latest,
      },
    });
    const records: LeagueMatchRecord[] = [];
    const versionEntries: string[] = [];
    const artifacts = new Map<string, string>();
    for (const m of matches) {
      const s = m.scheduleVersions[0];
      const r = m.resultVersions[0];
      const e = m.eligibilityVersions[0];
      if (!s) continue; // never happens after Lot 1E; a partial row is not guessed
      // An upcoming fixture (no result yet) has no eligibility version: it is eligible for
      // nothing until its result exists. A result without eligibility is partial: skipped.
      if (!e && r) continue;
      artifacts.set(s.sourceArtifact.id, s.sourceArtifact.sha256);
      if (r) artifacts.set(r.sourceArtifact.id, r.sourceArtifact.sha256);
      versionEntries.push(`${m.id}|${s.id}|${r?.id ?? '-'}|${e?.id ?? '-'}`);
      const played =
        r &&
        r.kind === 'REGULATION_FINAL' &&
        r.homeGoals !== null &&
        r.awayGoals !== null;
      records.push({
        matchId: m.id,
        seasonLabel: m.season.label,
        homeTeamId: m.homeTeamId,
        awayTeamId: m.awayTeamId,
        schedule: {
          versionId: s.id,
          scheduledKickoffAt: ms(s.scheduledKickoffAt),
          kickoffPrecision: s.kickoffPrecision,
          status: s.status,
          isConfirmed: s.isConfirmed,
          isNeutralVenue: s.isNeutralVenue,
          collectedAt: ms(s.sourceArtifact.collectedAt),
          availableAt: ms(s.availableAt),
          availabilityQuality: s.availabilityQuality,
        },
        result:
          played && r && r.homeGoals !== null && r.awayGoals !== null
            ? {
                homeGoals: r.homeGoals,
                awayGoals: r.awayGoals,
                collectedAt: ms(r.sourceArtifact.collectedAt),
                availableAt: ms(r.resultAvailableAt),
                availabilityQuality: r.resultAvailabilityQuality,
              }
            : null,
        eligibleForGoalModel: e?.eligibleForGoalModel ?? false,
        eligibleForRating: e?.eligibleForRating ?? false,
        eligibleForEvaluation: e?.eligibleForEvaluation ?? false,
      });
    }
    const sortedArtifacts = [...artifacts.entries()].sort(([a], [b]) =>
      a < b ? -1 : 1,
    );
    return {
      competitionCode,
      records,
      versionEntries: versionEntries.sort(),
      artifactIds: sortedArtifacts.map(([id]) => id),
      artifactSha256: sortedArtifacts.map(([, sha]) => sha).sort(),
    };
  }
}

const BATCH = 2000;

export class PrismaPredictionStore implements PredictionStore {
  constructor(private readonly prisma: PrismaClient) {}

  async saveManifest(manifest: ManifestRecord): Promise<string> {
    const found = await this.prisma.experimentManifest.findUnique({
      where: { manifestSha256: manifest.manifestSha256 },
      select: { id: true },
    });
    if (found) return found.id;
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.experimentManifest.create({
        data: {
          manifestSha256: manifest.manifestSha256,
          runKind: manifest.runKind,
          engineVersion: manifest.engineVersion,
          modelVersion: manifest.modelVersion,
          configSha256: manifest.configSha256,
          config: manifest.config as Prisma.InputJsonValue,
          datasetSha256: manifest.datasetSha256,
          numberConvention: manifest.numberConvention,
        },
        select: { id: true },
      });
      if (manifest.artifactIds.length > 0) {
        await tx.experimentManifestArtifact.createMany({
          data: manifest.artifactIds.map((artifactId) => ({
            manifestId: created.id,
            artifactId,
          })),
        });
      }
      return created.id;
    });
  }

  async savePredictions(
    manifestId: string,
    predictions: readonly PredictionRecord[],
    model: PredictionModel = 'POISSON',
  ): Promise<{ inserted: number; existing: number }> {
    const stored = await this.prisma.prediction.findMany({
      where: { manifestId, model },
      select: { matchId: true, scopeKey: true, decisionAt: true },
    });
    const key = (matchId: string, scopeKey: string, at: number) =>
      `${matchId}|${scopeKey}|${at}`;
    const known = new Set(
      stored.map((p) => key(p.matchId, p.scopeKey, p.decisionAt.getTime())),
    );
    const missing = predictions.filter(
      (p) => !known.has(key(p.matchId, p.scopeKey, p.decisionAt)),
    );
    for (let i = 0; i < missing.length; i += BATCH) {
      const batch = missing
        .slice(i, i + BATCH)
        .map((p) => ({ id: randomUUID(), p }));
      const goalRows = batch.flatMap(({ id, p }) =>
        'over25' in p.probabilities ? [{ id, g: p.probabilities }] : [],
      );
      await this.prisma.$transaction([
        this.prisma.prediction.createMany({
          data: batch.map(({ id, p }) => ({
            id,
            matchId: p.matchId,
            scheduleVersionId: p.scheduleVersionId,
            manifestId,
            model,
            scopeKey: p.scopeKey,
            decisionAt: new Date(p.decisionAt),
            lockAt: new Date(p.lockAt),
          })),
        }),
        this.prisma.predictionMatchResult.createMany({
          data: batch.map(({ id, p }) => ({
            predictionId: id,
            homeWin: p.probabilities.homeWin,
            draw: p.probabilities.draw,
            awayWin: p.probabilities.awayWin,
          })),
        }),
        ...(goalRows.length === 0
          ? []
          : [
              this.prisma.predictionOverUnder25.createMany({
                data: goalRows.map(({ id, g }) => ({
                  predictionId: id,
                  over: g.over25,
                  under: g.under25,
                })),
              }),
              this.prisma.predictionBtts.createMany({
                data: goalRows.map(({ id, g }) => ({
                  predictionId: id,
                  yes: g.bttsYes,
                  no: g.bttsNo,
                })),
              }),
            ]),
      ]);
    }
    return {
      inserted: missing.length,
      existing: predictions.length - missing.length,
    };
  }
}

/**
 * Historical CSV odds only: the market reference of every backtest and simulation. Odds collected
 * from another provider never enter it, whatever their operator or phase.
 */
export class PrismaMarketDataSource implements MarketDataSource {
  constructor(private readonly prisma: PrismaClient) {}

  async loadMarketQuotes(
    competitionCode: string,
  ): Promise<ReadonlyMap<string, readonly MarketQuote[]>> {
    const snapshots = await this.prisma.marketSnapshot.findMany({
      where: {
        match: { season: { competition: { code: competitionCode } } },
        sourceArtifact: { provider: { code: FOOTBALL_DATA_CO_UK } },
      },
      orderBy: { id: 'asc' },
      select: {
        matchId: true,
        market: true,
        declaredPhase: true,
        operator: { select: { code: true } },
        prices: { select: { outcome: true, decimalOdds: true } },
      },
    });
    const byMatch = new Map<string, MarketQuote[]>();
    for (const s of snapshots) {
      const prices: Record<string, number> = {};
      for (const p of s.prices) prices[p.outcome] = p.decimalOdds.toNumber();
      const list = byMatch.get(s.matchId) ?? [];
      list.push({
        operator: s.operator.code,
        market: s.market,
        phase: s.declaredPhase,
        prices,
      });
      byMatch.set(s.matchId, list);
    }
    return byMatch;
  }
}
