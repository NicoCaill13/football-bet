import {
  HistoryOdds,
  HistoryRow,
  MarketCode,
  OperatorCode,
  OutcomeCode,
  PricePhase,
} from '../../domain/history/history-row';
import { normalizeDecimalOdds } from '../../domain/history/odds';
import {
  CivilDate,
  instantFromUtcFields,
  isValidCivilDate,
} from '../../domain/shared/instant';
import { err, ok, Result } from '../../domain/shared/result';
import { londonLocalToUtc } from '../../domain/temporal/europe-london';
import { Kickoff } from '../../domain/temporal/lock';
import { CsvRow } from './csv';

/**
 * football-data.co.uk history row mapping. Columns are read by name. The kickoff time zone is an
 * ASSUMPTION (Europe/London), not a confirmed provider fact; it is recorded in the import tool
 * version and in the report.
 */
export const KICKOFF_TIME_ZONE_ASSUMPTION = 'Europe/London (assumed)';
export const ROW_MAPPER_VERSION = 'fdcouk-row-mapper-v1';

export interface OddsColumnGroup {
  readonly operator: OperatorCode;
  readonly market: MarketCode;
  readonly phase: PricePhase;
  readonly columns: Readonly<Partial<Record<OutcomeCode, string>>>;
}

const mr = (h: string, d: string, a: string) => ({
  HOME_WIN: h,
  DRAW: d,
  AWAY_WIN: a,
});
const ou = (over: string, under: string) => ({ OVER: over, UNDER: under });

/**
 * Independent market references; never substituted for one another. BbAv* (Betbrain average,
 * up to 2018/19) and Avg* (market average from 2019/20) are distinct operators: different
 * aggregators, different methods.
 */
export const ODDS_COLUMN_GROUPS: readonly OddsColumnGroup[] = [
  {
    operator: 'BET365',
    market: 'MATCH_RESULT',
    phase: 'PRE_CLOSING',
    columns: mr('B365H', 'B365D', 'B365A'),
  },
  {
    operator: 'BET365',
    market: 'MATCH_RESULT',
    phase: 'CLOSING',
    columns: mr('B365CH', 'B365CD', 'B365CA'),
  },
  {
    operator: 'BET365',
    market: 'OVER_UNDER_2_5',
    phase: 'PRE_CLOSING',
    columns: ou('B365>2.5', 'B365<2.5'),
  },
  {
    operator: 'BET365',
    market: 'OVER_UNDER_2_5',
    phase: 'CLOSING',
    columns: ou('B365C>2.5', 'B365C<2.5'),
  },
  {
    operator: 'PINNACLE',
    market: 'MATCH_RESULT',
    phase: 'PRE_CLOSING',
    columns: mr('PSH', 'PSD', 'PSA'),
  },
  {
    operator: 'PINNACLE',
    market: 'MATCH_RESULT',
    phase: 'CLOSING',
    columns: mr('PSCH', 'PSCD', 'PSCA'),
  },
  {
    operator: 'PINNACLE',
    market: 'OVER_UNDER_2_5',
    phase: 'PRE_CLOSING',
    columns: ou('P>2.5', 'P<2.5'),
  },
  {
    operator: 'PINNACLE',
    market: 'OVER_UNDER_2_5',
    phase: 'CLOSING',
    columns: ou('PC>2.5', 'PC<2.5'),
  },
  {
    operator: 'MARKET_AVERAGE',
    market: 'MATCH_RESULT',
    phase: 'PRE_CLOSING',
    columns: mr('AvgH', 'AvgD', 'AvgA'),
  },
  {
    operator: 'MARKET_AVERAGE',
    market: 'MATCH_RESULT',
    phase: 'CLOSING',
    columns: mr('AvgCH', 'AvgCD', 'AvgCA'),
  },
  {
    operator: 'MARKET_AVERAGE',
    market: 'OVER_UNDER_2_5',
    phase: 'PRE_CLOSING',
    columns: ou('Avg>2.5', 'Avg<2.5'),
  },
  {
    operator: 'MARKET_AVERAGE',
    market: 'OVER_UNDER_2_5',
    phase: 'CLOSING',
    columns: ou('AvgC>2.5', 'AvgC<2.5'),
  },
  {
    operator: 'MARKET_AVERAGE_BETBRAIN',
    market: 'MATCH_RESULT',
    phase: 'PRE_CLOSING',
    columns: mr('BbAvH', 'BbAvD', 'BbAvA'),
  },
  {
    operator: 'MARKET_AVERAGE_BETBRAIN',
    market: 'OVER_UNDER_2_5',
    phase: 'PRE_CLOSING',
    columns: ou('BbAv>2.5', 'BbAv<2.5'),
  },
];

export type RowAnomalyCode =
  | 'MISSING_REQUIRED_COLUMN'
  | 'INVALID_DATE'
  | 'INVALID_TIME'
  | 'NONEXISTENT_LOCAL_TIME'
  | 'AMBIGUOUS_LOCAL_TIME'
  | 'INVALID_SCORE'
  | 'PARTIAL_SCORE'
  | 'SAME_TEAM'
  | 'INCOMPLETE_MARKET'
  | 'INVALID_ODDS'
  | 'EXTRA_CELLS';

export interface RowAnomaly {
  readonly line: number;
  readonly code: RowAnomalyCode;
  readonly detail: string;
}

/** dd/mm/yy (2000-2099) or dd/mm/yyyy; impossible calendar dates are rejected. */
export function parseProviderDate(raw: string): CivilDate | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{2}|\d{4})$/.exec(raw.trim());
  if (!m) {
    return null;
  }
  const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  const date = { year, month: Number(m[2]), day: Number(m[1]) };
  return isValidCivilDate(date) ? date : null;
}

const SCORE = /^\d{1,2}$/;

function mapOdds(
  values: ReadonlyMap<string, string>,
  line: number,
  anomalies: RowAnomaly[],
): HistoryOdds[] {
  const mapped: HistoryOdds[] = [];
  for (const group of ODDS_COLUMN_GROUPS) {
    const entries = Object.entries(group.columns) as [OutcomeCode, string][];
    const raw = entries.map(([outcome, column]) => ({
      outcome,
      column,
      value: values.get(column) ?? '',
    }));
    const present = raw.filter((r) => r.value !== '');
    if (present.length === 0) {
      continue;
    }
    const tag = `${group.operator}/${group.market}/${group.phase}`;
    if (present.length < raw.length) {
      // No snapshot from an incomplete market, and never a substitute price.
      anomalies.push({
        line,
        code: 'INCOMPLETE_MARKET',
        detail: `${tag}: missing ${raw
          .filter((r) => r.value === '')
          .map((r) => r.column)
          .join(', ')}`,
      });
      continue;
    }
    const prices: Partial<Record<OutcomeCode, string>> = {};
    let valid = true;
    for (const r of raw) {
      const parsed = normalizeDecimalOdds(r.value);
      if (!parsed.ok) {
        anomalies.push({
          line,
          code: 'INVALID_ODDS',
          detail: `${tag}: ${r.column}=${r.value} (${parsed.error})`,
        });
        valid = false;
        break;
      }
      prices[r.outcome] = parsed.value;
    }
    if (valid) {
      mapped.push({
        operator: group.operator,
        market: group.market,
        phase: group.phase,
        prices,
      });
    }
  }
  return mapped;
}

/**
 * Maps one CSV row. A row-level failure returns the blocking anomaly; non-blocking anomalies
 * (incomplete or invalid markets, extra cells) are returned with the mapped row.
 */
export function mapHistoryRow(
  row: CsvRow,
): Result<
  { readonly row: HistoryRow; readonly anomalies: readonly RowAnomaly[] },
  RowAnomaly
> {
  const v = row.values;
  const fail = (code: RowAnomalyCode, detail: string) =>
    err<RowAnomaly>({ line: row.line, code, detail });
  for (const column of ['Div', 'Date', 'HomeTeam', 'AwayTeam']) {
    if (!v.get(column)) {
      return fail('MISSING_REQUIRED_COLUMN', column);
    }
  }
  const division = v.get('Div') as string;
  const homeTeamName = v.get('HomeTeam') as string;
  const awayTeamName = v.get('AwayTeam') as string;
  if (homeTeamName === awayTeamName) {
    return fail('SAME_TEAM', homeTeamName);
  }
  const date = parseProviderDate(v.get('Date') as string);
  if (!date) {
    return fail('INVALID_DATE', v.get('Date') as string);
  }

  let kickoff: Kickoff;
  const rawTime = v.get('Time') ?? '';
  if (rawTime === '') {
    const midnight = instantFromUtcFields({ ...date, hour: 0, minute: 0 });
    if (!midnight.ok) {
      return fail('INVALID_DATE', v.get('Date') as string);
    }
    kickoff = {
      kickoffPrecision: 'DATE_ONLY',
      scheduledKickoffAt: midnight.value,
    };
  } else {
    const t = /^(\d{2}):(\d{2})$/.exec(rawTime);
    if (!t) {
      return fail('INVALID_TIME', rawTime);
    }
    const utc = londonLocalToUtc({
      ...date,
      hour: Number(t[1]),
      minute: Number(t[2]),
    });
    if (!utc.ok) {
      const code =
        utc.error === 'NONEXISTENT_LOCAL_TIME' ||
        utc.error === 'AMBIGUOUS_LOCAL_TIME'
          ? utc.error
          : 'INVALID_TIME';
      return fail(code, `${v.get('Date')} ${rawTime}`);
    }
    kickoff = { kickoffPrecision: 'EXACT_TIME', scheduledKickoffAt: utc.value };
  }

  const fthg = v.get('FTHG') ?? '';
  const ftag = v.get('FTAG') ?? '';
  let score: HistoryRow['score'] = null;
  if (fthg !== '' || ftag !== '') {
    if (fthg === '' || ftag === '') {
      return fail('PARTIAL_SCORE', `FTHG=${fthg} FTAG=${ftag}`);
    }
    if (!SCORE.test(fthg) || !SCORE.test(ftag)) {
      return fail('INVALID_SCORE', `FTHG=${fthg} FTAG=${ftag}`);
    }
    score = { home: Number(fthg), away: Number(ftag) };
  }

  const anomalies: RowAnomaly[] = [];
  if (row.extraCells > 0) {
    anomalies.push({
      line: row.line,
      code: 'EXTRA_CELLS',
      detail: `${row.extraCells} non-empty cell(s) beyond header`,
    });
  }
  const odds = mapOdds(v, row.line, anomalies);
  return ok({
    row: {
      line: row.line,
      division,
      date,
      kickoff,
      homeTeamName,
      awayTeamName,
      score,
      odds,
    },
    anomalies,
  });
}
