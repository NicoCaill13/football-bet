import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Prisma, PrismaClient } from '.prisma/engine-client';
import { PublishedEvaluationReport } from '../../src/application/evaluation/evaluate-published';
import { createTestClient, truncateAll } from './engine-test-db';
import { applyRestrictedRole, restrictedUrl } from './restricted-role';
import { runCli } from './run-cli';

const DAY = 86_400_000;
const PROBABILITIES = {
  matchResult: { create: { homeWin: 0.5, draw: 0.3, awayWin: 0.2 } },
  overUnder25: { create: { over: 0.6, under: 0.4 } },
  btts: { create: { yes: 0.55, no: 0.45 } },
};

/**
 * Real publications, guard triggers included: the matches kick off a few seconds after their
 * prediction, and the command runs once they have started.
 */
describe('evaluate-published (integration, synthetic data)', () => {
  let prisma: PrismaClient;
  const directory = mkdtempSync(join(tmpdir(), 'evaluate-published-'));
  const file = join(directory, 'report.json');
  const artifacts: string[] = [];
  const manifests: Record<string, string> = {};
  const seasons: Record<string, string> = {};
  let teams: string[];
  let kickoff: number;
  let now: number;
  let nextPair = 0;

  /** Home / away pairs, never used twice. */
  const pair = () => {
    const [i, j] = [Math.floor(nextPair / 12), nextPair % 12];
    nextPair += 1;
    return { homeTeamId: teams[i], awayTeamId: teams[12 + j] };
  };

  const schedule = (
    matchId: string,
    version: number,
    at: number,
    changes: Partial<Prisma.MatchScheduleVersionUncheckedCreateInput> = {},
  ) =>
    prisma.matchScheduleVersion.create({
      data: {
        matchId,
        version,
        scheduledKickoffAt: new Date(at),
        kickoffPrecision: 'EXACT_TIME',
        status: 'SCHEDULED',
        isConfirmed: true,
        isNeutralVenue: false,
        availableAt: new Date(now),
        availabilityQuality: 'OBSERVED',
        sourceArtifactId: artifacts[version - 1],
        ...changes,
      },
    });

  async function result(
    matchId: string,
    goals: readonly [number, number],
    options: {
      version?: number;
      availableAt?: number;
      kind?: 'REGULATION_FINAL' | 'ADMINISTRATIVE_AWARD';
    } = {},
  ) {
    const {
      version = 1,
      availableAt = now,
      kind = 'REGULATION_FINAL',
    } = options;
    const regular = kind === 'REGULATION_FINAL';
    const row = await prisma.matchResultVersion.create({
      data: {
        matchId,
        version,
        kind,
        homeGoals: goals[0],
        awayGoals: goals[1],
        resultAvailableAt: new Date(availableAt),
        resultAvailabilityQuality: 'OBSERVED',
        sourceArtifactId: artifacts[version - 1],
      },
    });
    await prisma.matchEligibilityVersion.create({
      data: {
        matchId,
        version,
        resultVersionId: row.id,
        eligibleForRating: regular,
        eligibleForGoalModel: regular,
        eligibleForXgModel: regular,
        eligibleForEvaluation: regular,
        reason: regular ? 'REGULAR_RESULT' : 'ADMINISTRATIVE_AWARD',
        decidedBy: 'RULE',
        ruleVersion: 'test',
      },
    });
  }

  async function match(at = kickoff, competition = 'PL') {
    const { id } = await prisma.match.create({
      data: {
        seasonId: seasons[competition],
        stageCode: 'REGULAR_SEASON',
        ...pair(),
      },
    });
    const { id: scheduleVersionId } = await schedule(id, 1, at);
    return { id, scheduleVersionId };
  }

  const predict = (
    m: { id: string; scheduleVersionId: string },
    options: {
      at?: number;
      decisionAt?: number;
      manifest?: string;
      model?: 'POISSON' | 'ELO';
      markets?: Partial<Prisma.PredictionUncheckedCreateInput>;
    } = {},
  ) =>
    prisma.prediction.create({
      data: {
        matchId: m.id,
        scheduleVersionId: m.scheduleVersionId,
        manifestId: manifests[options.manifest ?? 'first'],
        model: options.model ?? 'POISSON',
        scopeKey: 'competition=PL',
        decisionAt: new Date(options.decisionAt ?? now - 1_000),
        lockAt: new Date(options.at ?? kickoff),
        ...(options.markets ?? PROBABILITIES),
      },
    });

  const evaluate = (...args: string[]) => {
    const run = runCli('evaluate-published', [...args, '--report', file], {
      env: { ENGINE_DATABASE_URL: restrictedUrl() },
    });
    expect([run.code, run.stderr]).toEqual([0, '']);
    return {
      stdout: run.stdout,
      report: JSON.parse(
        readFileSync(file, 'utf8'),
      ) as PublishedEvaluationReport,
    };
  };

  async function rowCounts(): Promise<Record<string, number>> {
    const tables = await prisma.$queryRaw<{ name: string }[]>`
      SELECT tablename AS "name" FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`;
    const counts: Record<string, number> = {};
    for (const { name } of tables) {
      const [{ n }] = await prisma.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM "${name}"`,
      );
      counts[name] = n;
    }
    return counts;
  }

  beforeAll(async () => {
    prisma = createTestClient();
    await truncateAll(prisma);
    await applyRestrictedRole(prisma);
    const provider = await prisma.provider.create({
      data: { code: 'SYNTHETIC', name: 'Synthetic provider' },
    });
    const collectedAt = new Date();
    const collection = await prisma.sourceCollection.create({
      data: {
        providerId: provider.id,
        kind: 'API_SYNC',
        status: 'COMPLETED',
        toolVersion: 'test',
        startedAt: collectedAt,
      },
    });
    for (const c of ['a', 'b']) {
      const artifact = await prisma.sourceArtifact.create({
        data: {
          providerId: provider.id,
          sha256: c.repeat(64),
          byteSize: 1,
          mediaType: 'text/plain',
          collectedAt,
          collections: {
            create: {
              collectionId: collection.id,
              collectedAt,
              originalName: `synthetic-${c}.json`,
            },
          },
        },
      });
      artifacts.push(artifact.id);
    }
    for (const [name, runKind] of [
      ['first', 'PRE_MATCH'],
      ['second', 'PRE_MATCH'],
      ['backtest', 'BACKTEST'],
    ] as const) {
      const sha = String(Object.keys(manifests).length + 1).repeat(64);
      const manifest = await prisma.experimentManifest.create({
        data: {
          manifestSha256: sha,
          runKind,
          engineVersion: 'test',
          modelVersion: `model-${name}`,
          configSha256: sha,
          config: {},
          datasetSha256: sha,
          numberConvention: 'test',
        },
      });
      manifests[name] = manifest.id;
    }
    for (const code of ['PL', 'PPL']) {
      const competition = await prisma.competition.create({
        data: { code, name: code, kind: 'DOMESTIC_LEAGUE' },
      });
      const season = await prisma.season.create({
        data: {
          competitionId: competition.id,
          label: '2026-2027',
          startsOn: new Date('2026-07-01'),
          endsOn: new Date('2027-06-30'),
        },
      });
      seasons[code] = season.id;
    }
    teams = await Promise.all(
      Array.from({ length: 24 }, async (_, i) => {
        const name = `Synthetic ${i}`;
        return (await prisma.team.create({ data: { name } })).id;
      }),
    );

    // 100 past matches known before every prediction: 2-1, 0-0 or 0-1.
    now = Date.now();
    for (let i = 0; i < 100; i += 1) {
      const m = await match(now - 30 * DAY);
      const goals = i % 10 < 5 ? [2, 1] : i % 10 < 8 ? [0, 0] : [0, 1];
      await result(m.id, goals as [number, number], {
        availableAt: now - 20 * DAY,
      });
    }

    now = Date.now();
    kickoff = now + 6_000;
    const elo = {
      matchResult: { create: { homeWin: 0.4, draw: 0.3, awayWin: 0.3 } },
    };
    const twice = await match();
    await predict(twice, {
      decisionAt: now - 5_000,
      markets: {
        matchResult: { create: { homeWin: 0.1, draw: 0.1, awayWin: 0.8 } },
      },
    });
    await predict(twice, { manifest: 'second' });
    await predict(twice, { model: 'ELO', markets: elo });
    const corrected = await match();
    await predict(corrected);
    const sameKickoff = await match();
    await predict(sameKickoff);
    const moved = await match();
    await predict(moved);
    const republished = await match(kickoff + DAY);
    await predict(republished, {
      at: kickoff + DAY,
      decisionAt: now - 5_000,
    });
    const cancelled = await match();
    await predict(cancelled);
    const withoutResult = await match();
    await predict(withoutResult);
    const award = await match();
    await predict(award);
    const upcoming = await match(kickoff + 5 * DAY);
    await predict(upcoming, { at: kickoff + 5 * DAY });
    const backtestOnly = await match();
    await predict(backtestOnly, { manifest: 'backtest' });
    const context = await match(kickoff, 'PPL');

    await schedule(sameKickoff.id, 2, kickoff, { isConfirmed: false });
    await schedule(moved.id, 2, kickoff - 1_000);
    await schedule(cancelled.id, 2, kickoff, { status: 'CANCELLED' });
    const v2 = await schedule(republished.id, 2, kickoff);
    await predict({ id: republished.id, scheduleVersionId: v2.id });

    if (Date.now() >= kickoff)
      throw new Error('Publications took longer than the kickoff delay.');
    await new Promise((r) => setTimeout(r, kickoff - Date.now() + 500));
    now = Date.now();
    for (const m of [
      twice,
      sameKickoff,
      moved,
      republished,
      backtestOnly,
      context,
    ])
      await result(m.id, [2, 1]);
    await result(corrected.id, [2, 1]);
    await result(corrected.id, [0, 1], { version: 2 });
    await result(award.id, [3, 0], { kind: 'ADMINISTRATIVE_AWARD' });
  }, 60_000);

  afterAll(async () => {
    rmSync(directory, { recursive: true, force: true });
    await truncateAll(prisma);
    await prisma.$disconnect();
  });

  it('evaluates the last real publication only, and writes nothing', async () => {
    const before = await rowCounts();
    const { report, stdout } = evaluate();
    expect(await rowCounts()).toEqual(before);
    expect(before.Prediction).toBeGreaterThan(0);

    expect(report.models.map((m) => m.model)).toEqual(['ELO', 'POISSON']);
    const [elo, poisson] = report.models;
    expect([elo.published, elo.evaluated]).toEqual([1, 1]);
    expect(poisson.published).toBe(9);
    expect(poisson.evaluated).toBe(4);
    expect(poisson.correctedResults).toBe(1);
    expect(poisson.excluded).toEqual({
      SCHEDULE_CHANGED: 1,
      NOT_SCHEDULED: 1,
      AWAITING_RESULT: 1,
      NOT_ELIGIBLE: 1,
      NOT_KICKED_OFF: 1,
    });
    // Three home wins at 0.5, and the corrected away win at 0.2.
    expect(poisson.global.MATCH_RESULT!.logLoss).toBeCloseTo(
      (3 * Math.LN2 - Math.log(0.2)) / 4,
      10,
    );
    expect(Object.keys(poisson.byModelVersion)).toEqual([
      'model-first',
      'model-second',
    ]);
    expect(report.driftDetected).toBe(false);
    expect(stdout).toContain('SAMPLE_TOO_SMALL');
  }, 60_000);

  it('compares the three markets with what was known before the decision', () => {
    const { global } = evaluate().report.models[1];
    for (const e of [global.OVER_UNDER_2_5!, global.BTTS!]) {
      expect(e.gain.count).toBe(4);
      expect(e.baselineLogLoss).toBeCloseTo(Math.LN2, 10);
    }
    expect(global.MATCH_RESULT!.baselineLogLoss).toBeCloseTo(
      (3 * Math.LN2 - Math.log(0.2)) / 4,
      10,
    );
  }, 60_000);

  it('covers the forecast competitions only, unpublished matches included', () => {
    const { competitions, models } = evaluate().report;
    expect(competitions).toEqual(['L1', 'LL', 'PL', 'SA', 'BUN', 'UCL']);
    // The backtest-only match is not published; the PPL one is out of scope.
    expect(models[1].coverage).toMatchObject({
      finished: 6,
      evaluated: 4,
      excluded: 1,
      notPublished: 1,
    });
  }, 60_000);

  it('keeps the matches of the window', () => {
    const { report, stdout } = evaluate('--from', '2100-01-01');
    expect(report.models).toEqual([]);
    expect(stdout).toContain('No published prediction in this window.');
  }, 60_000);

  it.each([
    [['--competitions', 'PPL'], '--competitions accepts'],
    [['--from', '2026-13-01'], '--from expects a date'],
    [['--from', '2027-01-02', '--to', '2027-01-02'], '--from must be before'],
    [['--unknown'], 'Unknown option'],
  ])(
    'refuses %j before any database access',
    (args, message) => {
      const run = runCli('evaluate-published', args, {
        env: { ENGINE_DATABASE_URL: '' },
      });
      expect(run.code).toBe(1);
      expect(run.stderr).toContain(message);
    },
    60_000,
  );
});
