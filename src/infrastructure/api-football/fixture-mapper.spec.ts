import { toIso } from '../../domain/shared/instant';
import { finishedFixtureId, mapFixtures, stageCodeOf } from './fixture-mapper';

const EXPECTED = { league: '94', season: 2023 };
const item = (over: {
  id?: number;
  status?: string;
  date?: string;
  round?: string;
  league?: object;
  goals?: object;
  score?: object;
  teams?: object;
}) => ({
  fixture: {
    id: over.id ?? 1,
    date: over.date ?? '2023-08-13T19:30:00+00:00',
    status: { short: over.status ?? 'FT' },
  },
  league: {
    id: 94,
    season: 2023,
    round: over.round ?? 'Regular Season - 1',
    ...over.league,
  },
  teams: over.teams ?? {
    home: { id: 10, name: 'Synthetic Home' },
    away: { id: 20, name: 'Synthetic Away' },
  },
  goals: over.goals ?? { home: 2, away: 1 },
  score: over.score ?? { fulltime: { home: 2, away: 1 } },
});
const map = (over: Parameters<typeof item>[0]) =>
  mapFixtures([item(over)], EXPECTED);

describe('API-Football fixture mapping', () => {
  it('maps a finished match with its UTC kickoff and 90-minute score', () => {
    const { observations, anomalies, season } = map({});
    expect(anomalies).toEqual([]);
    expect(observations[0]).toMatchObject({
      externalMatchId: '1',
      stageCode: 'REGULAR_SEASON',
      homeTeam: { externalId: '10', name: 'Synthetic Home' },
      result: {
        kind: 'REGULATION_FINAL',
        homeGoals: 2,
        awayGoals: 1,
        wentBeyondRegulation: false,
      },
    });
    expect(toIso(observations[0].kickoff.scheduledKickoffAt)).toBe(
      '2023-08-13T19:30:00.000Z',
    );
    expect(season).toEqual({
      startYear: 2023,
      startDate: '2023-08-13',
      endDate: '2023-08-13',
    });
  });

  it.each(['AET', 'PEN'])('%s: keeps the 90-minute score only', (status) => {
    const { observations } = map({
      status,
      goals: { home: 3, away: 1 },
      score: {
        fulltime: { home: 1, away: 1 },
        extratime: { home: 2, away: 0 },
      },
    });
    expect(observations[0].result).toEqual({
      kind: 'REGULATION_FINAL',
      homeGoals: 1,
      awayGoals: 1,
      wentBeyondRegulation: true,
    });
  });

  it.each(['1H', 'HT', '2H', 'ET', 'P', 'LIVE', 'INT', 'NS', 'PST', '??'])(
    'drops a %s match, even if the provider ignores the filter',
    (status) => {
      const { observations, anomalies } = map({ status });
      expect(observations).toEqual([]);
      expect(anomalies[0].code).toBe('NOT_FINISHED_DROPPED');
      expect(finishedFixtureId(item({ status }))).toBeNull();
    },
  );

  it.each(['AWD', 'WO'])('%s: administrative result', (status) => {
    expect(map({ status }).observations[0].result?.kind).toBe(
      'ADMINISTRATIVE_AWARD',
    );
  });

  it.each([
    ['ABANDONED_NOT_IMPORTED', { status: 'ABD' }],
    ['NO_REGULATION_SCORE', { score: { fulltime: { home: null, away: 1 } } }],
    ['NO_REGULATION_SCORE', { goals: { home: 4, away: 1 } }],
    ['INVALID_MATCH', { league: { id: 95 } }],
    ['INVALID_MATCH', { league: { season: 2022 } }],
    ['INVALID_MATCH', { teams: { home: null, away: null } }],
    ['INVALID_KICKOFF', { date: 'soon' }],
  ])('%s: no observation', (code, over) => {
    const { observations, anomalies, season } = map(over);
    expect(observations).toEqual([]);
    expect(anomalies).toMatchObject([{ externalMatchId: '1', code }]);
    expect(season).toBeNull();
  });

  it('derives the stage from the round', () => {
    expect(stageCodeOf('Regular Season - 34', '94-2023')).toBe(
      'REGULAR_SEASON',
    );
    expect(stageCodeOf('Championship Round - 2', '94-2023')).toBe(
      'CHAMPIONSHIP_ROUND',
    );
    expect(stageCodeOf('Relegation Round', '94-2023')).toBe('RELEGATION_ROUND');
  });

  it('splits a season where clubs meet twice at the same home', () => {
    expect(stageCodeOf('Regular Season - 18', '419-2024')).toBe(
      'REGULAR_SEASON',
    );
    expect(stageCodeOf('Regular Season - 19', '419-2024')).toBe(
      'REGULAR_SEASON_SECOND_HALF',
    );
  });
});
