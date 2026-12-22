import { toIso } from '../../domain/shared/instant';
import { CsvRow, parseCsv } from './csv';
import { mapHistoryRow, parseProviderDate } from './row-mapper';

const HEADER =
  'Div,Date,Time,HomeTeam,AwayTeam,FTHG,FTAG,B365H,B365D,B365A,B365>2.5,B365<2.5,PSH,PSD,PSA,AvgH,AvgD,AvgA';

const rowOf = (csvLine: string, header = HEADER): CsvRow =>
  parseCsv(`${header}\n${csvLine}\n`).rows[0];

describe('parseProviderDate', () => {
  it('reads dd/mm/yy and dd/mm/yyyy', () => {
    expect(parseProviderDate('09/08/19')).toEqual({
      year: 2019,
      month: 8,
      day: 9,
    });
    expect(parseProviderDate('09/08/2019')).toEqual({
      year: 2019,
      month: 8,
      day: 9,
    });
  });

  it.each(['30/02/2025', '29/02/25', '9/8/19', '2019-08-09', '09/08/219'])(
    'rejects %s',
    (raw) => {
      expect(parseProviderDate(raw)).toBeNull();
    },
  );

  it('accepts 29 February of a leap year', () => {
    expect(parseProviderDate('29/02/24')).toEqual({
      year: 2024,
      month: 2,
      day: 29,
    });
  });
});

describe('mapHistoryRow', () => {
  it('maps a full row with London kickoff time, score and complete markets', () => {
    const r = mapHistoryRow(
      rowOf(
        'F1,09/08/2019,19:45,Monaco,Lyon,0,3,3.4,3.6,2.1,1.66,2.2,3.5,3.7,2.15,3.3,3.55,2.08',
      ),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const row = r.value.row;
    expect(row.kickoff.kickoffPrecision).toBe('EXACT_TIME');
    expect(toIso(row.kickoff.scheduledKickoffAt)).toBe(
      '2019-08-09T18:45:00.000Z',
    );
    expect(row.score).toEqual({ home: 0, away: 3 });
    expect(row.odds.map((o) => `${o.operator}/${o.market}/${o.phase}`)).toEqual(
      [
        'BET365/MATCH_RESULT/PRE_CLOSING',
        'BET365/OVER_UNDER_2_5/PRE_CLOSING',
        'PINNACLE/MATCH_RESULT/PRE_CLOSING',
        'MARKET_AVERAGE/MATCH_RESULT/PRE_CLOSING',
      ],
    );
    expect(row.odds[0].prices).toEqual({
      HOME_WIN: '3.4',
      DRAW: '3.6',
      AWAY_WIN: '2.1',
    });
    expect(r.value.anomalies).toEqual([]);
  });

  it('marks a row without Time as DATE_ONLY at 00:00 UTC', () => {
    const header = 'Div,Date,HomeTeam,AwayTeam,FTHG,FTAG';
    const r = mapHistoryRow(
      rowOf('E0,08/08/15,Bournemouth,Aston Villa,0,1', header),
    );
    expect(r.ok && r.value.row.kickoff.kickoffPrecision).toBe('DATE_ONLY');
    expect(r.ok && toIso(r.value.row.kickoff.scheduledKickoffAt)).toBe(
      '2015-08-08T00:00:00.000Z',
    );
  });

  it('keeps an unplayed current-season fixture with a null score', () => {
    const r = mapHistoryRow(rowOf('F1,15/05/2027,20:00,Lens,Lille,,'));
    expect(r.ok && r.value.row.score).toBeNull();
  });

  it('never builds a snapshot from an incomplete market and never substitutes', () => {
    const r = mapHistoryRow(
      rowOf('F1,09/08/2019,19:45,Monaco,Lyon,0,3,3.4,,2.1,,,,,,3.3,3.55,2.08'),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.row.odds.map((o) => o.operator)).toEqual(['MARKET_AVERAGE']);
    expect(r.value.anomalies).toEqual([
      {
        line: 2,
        code: 'INCOMPLETE_MARKET',
        detail: 'BET365/MATCH_RESULT/PRE_CLOSING: missing B365D',
      },
    ]);
  });

  it('drops a market with an invalid price and reports it', () => {
    const r = mapHistoryRow(
      rowOf('F1,09/08/2019,19:45,Monaco,Lyon,0,3,1.00,3.6,2.1'),
    );
    expect(r.ok && r.value.row.odds).toEqual([]);
    expect(r.ok && r.value.anomalies[0].code).toBe('INVALID_ODDS');
  });

  it.each([
    ['F1,30/02/2019,19:45,Monaco,Lyon,0,3', 'INVALID_DATE'],
    ['F1,09/08/2019,7pm,Monaco,Lyon,0,3', 'INVALID_TIME'],
    ['E0,30/03/2025,01:30,Arsenal,Chelsea,1,1', 'NONEXISTENT_LOCAL_TIME'],
    ['E0,26/10/2025,01:30,Arsenal,Chelsea,1,1', 'AMBIGUOUS_LOCAL_TIME'],
    ['F1,09/08/2019,19:45,Monaco,Lyon,0,', 'PARTIAL_SCORE'],
    ['F1,09/08/2019,19:45,Monaco,Lyon,0,x', 'INVALID_SCORE'],
    ['F1,09/08/2019,19:45,Monaco,Monaco,0,0', 'SAME_TEAM'],
    ['F1,09/08/2019,19:45,,Lyon,0,3', 'MISSING_REQUIRED_COLUMN'],
  ])('rejects %s with %s', (line, code) => {
    const r = mapHistoryRow(rowOf(line));
    expect(r.ok ? null : r.error.code).toBe(code);
  });

  it('maps closing and Betbrain columns to distinct operators and phases', () => {
    const header =
      'Div,Date,HomeTeam,AwayTeam,FTHG,FTAG,B365CH,B365CD,B365CA,BbAvH,BbAvD,BbAvA,BbAv>2.5,BbAv<2.5';
    const r = mapHistoryRow(
      rowOf(
        'D1,14/08/15,Bayern Munich,Hamburg,5,0,1.1,9,21,1.12,8.5,19,1.4,2.9',
        header,
      ),
    );
    expect(
      r.ok &&
        r.value.row.odds.map((o) => `${o.operator}/${o.market}/${o.phase}`),
    ).toEqual([
      'BET365/MATCH_RESULT/CLOSING',
      'MARKET_AVERAGE_BETBRAIN/MATCH_RESULT/PRE_CLOSING',
      'MARKET_AVERAGE_BETBRAIN/OVER_UNDER_2_5/PRE_CLOSING',
    ]);
  });

  it('reports extra cells without rejecting the row', () => {
    const header = 'Div,Date,HomeTeam,AwayTeam,FTHG,FTAG';
    const r = mapHistoryRow(
      rowOf('SP1,21/08/15,Malaga,Sevilla,0,0,,zzz', header),
    );
    expect(r.ok && r.value.anomalies.map((a) => a.code)).toEqual([
      'EXTRA_CELLS',
    ]);
  });

  it('is deterministic for identical input', () => {
    const line =
      'F1,09/08/2019,19:45,Monaco,Lyon,0,3,3.4,3.6,2.1,1.66,2.2,3.5,3.7,2.15,3.3,3.55,2.08';
    expect(mapHistoryRow(rowOf(line))).toEqual(mapHistoryRow(rowOf(line)));
  });
});
