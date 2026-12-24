import { comparePaired } from '../../domain/evaluation/paired-comparison';
import {
  MARGIN_METHODS,
  MarginMethod,
  removeMargin,
} from '../../domain/market/margin-removal';
import {
  isOver25,
  scoreBinary,
  scoreMatchResult,
} from '../../domain/model/metrics';
import { MarketQuote } from '../ports/market-data-source';
import { MarketReferenceLine } from './comparison-report';
import { mean } from './model-scores';
import { ComparedModel, PerimeterMatch } from './test-perimeter';

type ReferenceMarket = MarketReferenceLine['market'];

/** One homogeneous series of quotes: never mixed with another operator or phase. */
export interface MarketSeries {
  readonly operator: string;
  readonly market: ReferenceMarket;
  readonly phase: string;
}

export type QuotesOf = (match: {
  readonly id: string;
  readonly code: string;
}) => readonly MarketQuote[];

const MARKETS: Readonly<
  Record<
    ReferenceMarket,
    {
      readonly outcomes: readonly string[];
      readonly field: 'matchResult' | 'overUnder25';
      readonly models: readonly ComparedModel[];
    }
  >
> = {
  MATCH_RESULT: {
    outcomes: ['HOME_WIN', 'DRAW', 'AWAY_WIN'],
    field: 'matchResult',
    models: ['POISSON', 'DIXON_COLES', 'ELO'],
  },
  OVER_UNDER_2_5: {
    outcomes: ['OVER', 'UNDER'],
    field: 'overUnder25',
    models: ['POISSON', 'DIXON_COLES'],
  },
};

export type SeriesReference =
  | { readonly status: 'OK'; readonly probabilities: readonly number[] }
  | { readonly status: 'NO_QUOTE' | 'INVALID' };

/** Margin-free probabilities of one series for one match. */
export function seriesReference(
  quotes: readonly MarketQuote[],
  series: MarketSeries,
  method: MarginMethod,
): SeriesReference {
  const quote = quotes.find(
    (q) =>
      q.operator === series.operator &&
      q.market === series.market &&
      q.phase === series.phase,
  );
  if (!quote) return { status: 'NO_QUOTE' };
  const { outcomes } = MARKETS[series.market];
  const reference = removeMargin(
    method,
    outcomes.map((o) => quote.prices[o]),
    outcomes.length,
  );
  return reference.ok
    ? { status: 'OK', probabilities: reference.value.probabilities }
    : { status: 'INVALID' };
}

/** Market references, one series at a time, each on its own subset of the perimeter. */
export function compareWithMarket(
  matches: readonly PerimeterMatch[],
  quotesOf: QuotesOf,
): MarketReferenceLine[] {
  const series = new Map<string, MarketSeries>();
  for (const match of matches)
    for (const { operator, market, phase } of quotesOf(match))
      if (market !== 'BTTS')
        series.set(`${operator}|${market}|${phase}`, {
          operator,
          market,
          phase,
        });
  return [...series.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .flatMap(([, s]) => seriesLines(matches, quotesOf, s));
}

function seriesLines(
  matches: readonly PerimeterMatch[],
  quotesOf: QuotesOf,
  series: MarketSeries,
): MarketReferenceLine[] {
  const { field, models } = MARKETS[series.market];
  const lossesOf = (method: MarginMethod) => {
    const losses = new Map<string, number>();
    let invalid = 0;
    for (const match of matches) {
      const ref = seriesReference(quotesOf(match), series, method);
      if (ref.status === 'INVALID') invalid += 1;
      if (ref.status === 'OK')
        losses.set(
          match.id,
          referenceLogLoss(series.market, ref.probabilities, match),
        );
    }
    return { losses, invalid };
  };
  const reference = lossesOf('MULTIPLICATIVE').losses;
  return MARGIN_METHODS.map((method) => {
    const { losses, invalid } = lossesOf(method);
    const quoted = matches.filter((m) => losses.has(m.id));
    return {
      ...series,
      method,
      count: quoted.length,
      invalid,
      marketLogLoss: mean(quoted.map((m) => losses.get(m.id)!)),
      vsMultiplicative:
        method === 'MULTIPLICATIVE'
          ? null
          : comparePaired(
              quoted
                .filter((m) => reference.has(m.id))
                .map((m) => ({
                  block: m.block,
                  lossA: losses.get(m.id)!,
                  lossB: reference.get(m.id)!,
                })),
            ),
      vs: Object.fromEntries(
        models.map((model) => {
          const modelLoss = (m: PerimeterMatch) =>
            m.scores[model][field]!.logLoss;
          return [
            model,
            {
              modelLogLoss: mean(quoted.map(modelLoss)),
              paired: comparePaired(
                quoted.map((m) => ({
                  block: m.block,
                  lossA: modelLoss(m),
                  lossB: losses.get(m.id)!,
                })),
              ),
            },
          ];
        }),
      ),
    };
  });
}

function referenceLogLoss(
  market: ReferenceMarket,
  p: readonly number[],
  { homeGoals, awayGoals }: PerimeterMatch,
): number {
  return market === 'MATCH_RESULT'
    ? scoreMatchResult(
        { homeWin: p[0], draw: p[1], awayWin: p[2] },
        homeGoals,
        awayGoals,
      ).logLoss
    : scoreBinary(p[0], p[1], isOver25(homeGoals, awayGoals)).logLoss;
}
