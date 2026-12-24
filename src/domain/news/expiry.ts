import { Instant, MS_PER_DAY } from '../shared/instant';
import { TimestampQuality } from '../temporal/availability';
import { IssuerMatch, StatedEnd } from './news-fact';

export const DEFAULT_VALIDITY_DAYS = 7;

export type ExpiryRule =
  | 'STATED_DATE'
  | 'STATED_DURATION'
  | 'MATCH_KICKOFF'
  | 'STATED_DAY'
  | 'NEXT_KNOWN_MATCH'
  | 'DEFAULT_VALIDITY';

export interface Expiry {
  readonly at: Instant;
  readonly rule: ExpiryRule;
  readonly quality: Exclude<TimestampQuality, 'OBSERVED'>;
}

/** A DATE_ONLY kickoff is stored at 00:00 UTC: the fact holds for that whole day. */
const endOf = (m: IssuerMatch): Instant =>
  m.kickoffPrecision === 'EXACT_TIME'
    ? m.kickoffAt
    : ((m.kickoffAt + MS_PER_DAY) as Instant);

/**
 * Expiry of a fact, decided once at insertion and stored: a later postponement never extends it.
 * What the text states wins; otherwise the next known match, never beyond DEFAULT_VALIDITY_DAYS.
 * Without any known match (club out of coverage) the default validity applies alone.
 */
export function decideExpiry(input: {
  readonly publishedAt: Instant;
  readonly statedEnd: StatedEnd | null;
  readonly linked: IssuerMatch | null;
  readonly day: Instant | null;
  readonly matches: readonly IssuerMatch[];
}): Expiry {
  const { publishedAt, statedEnd, linked, day } = input;
  if (statedEnd?.kind === 'DATE') {
    return { at: statedEnd.at, rule: 'STATED_DATE', quality: 'PUBLISHED' };
  }
  if (statedEnd?.kind === 'DURATION') {
    return { at: statedEnd.at, rule: 'STATED_DURATION', quality: 'ESTIMATED' };
  }
  if (linked) {
    return { at: endOf(linked), rule: 'MATCH_KICKOFF', quality: 'PUBLISHED' };
  }
  if (day !== null) {
    return {
      at: (day + MS_PER_DAY) as Instant,
      rule: 'STATED_DAY',
      quality: 'PUBLISHED',
    };
  }
  const limit = (publishedAt + DEFAULT_VALIDITY_DAYS * MS_PER_DAY) as Instant;
  const next = input.matches
    .map(endOf)
    .filter((at) => at > publishedAt)
    .sort((a, b) => a - b)[0];
  return next !== undefined && next <= limit
    ? { at: next, rule: 'NEXT_KNOWN_MATCH', quality: 'ESTIMATED' }
    : { at: limit, rule: 'DEFAULT_VALIDITY', quality: 'ESTIMATED' };
}
