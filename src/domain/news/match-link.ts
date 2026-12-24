import { normalizeName } from '../identity/identity-resolution';
import { Instant, MS_PER_DAY } from '../shared/instant';
import { startOfUtcDay } from './calendar-words';
import { IssuerMatch } from './news-fact';

/** Matches of the issuer considered, from the publication instant. */
export const LINK_WINDOW_DAYS = 14;

export type LinkOutcome =
  'LINKED' | 'NO_SIGNAL' | 'NO_CANDIDATE' | 'SEVERAL_CANDIDATES';

export interface MatchLink {
  readonly outcome: LinkOutcome;
  readonly match: IssuerMatch | null;
}

const mentions = (text: string, names: readonly string[]): boolean => {
  const padded = ` ${normalizeName(text)} `;
  return names.some((n) => n !== '' && padded.includes(` ${n} `));
};

/**
 * Attaches a fact to a match of its issuer. Closed set and exact normalized names only: exactly
 * one match must satisfy every signal (opponent named, day stated); zero or several refuse.
 */
export function linkMatch(input: {
  readonly sentence: string;
  readonly document: string;
  readonly day: Instant | null;
  readonly publishedAt: Instant;
  readonly matches: readonly IssuerMatch[];
}): MatchLink {
  const { day, publishedAt } = input;
  const candidates = input.matches.filter(
    (m) =>
      m.kickoffAt > publishedAt &&
      m.kickoffAt <= publishedAt + LINK_WINDOW_DAYS * MS_PER_DAY,
  );
  const named = (text: string) =>
    candidates.filter((m) => mentions(text, m.opponentNames));
  const inSentence = named(input.sentence);
  const byName = inSentence.length > 0 ? inSentence : named(input.document);
  if (byName.length === 0 && day === null) {
    return { outcome: 'NO_SIGNAL', match: null };
  }
  const kept = (byName.length > 0 ? byName : candidates).filter(
    (m) => day === null || startOfUtcDay(m.kickoffAt) === day,
  );
  if (kept.length === 1) return { outcome: 'LINKED', match: kept[0] };
  return {
    outcome: kept.length === 0 ? 'NO_CANDIDATE' : 'SEVERAL_CANDIDATES',
    match: null,
  };
}
