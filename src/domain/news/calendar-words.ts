import { normalizeName } from '../identity/identity-resolution';
import { Instant, MS_PER_DAY } from '../shared/instant';
import { StatedEnd } from './news-fact';

const WEEKDAYS: Readonly<Record<string, number>> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
  dimanche: 0,
  lundi: 1,
  mardi: 2,
  mercredi: 3,
  jeudi: 4,
  vendredi: 5,
  samedi: 6,
};

const MONTHS: Readonly<Record<string, number>> = {
  january: 0,
  february: 1,
  march: 2,
  april: 3,
  may: 4,
  june: 5,
  july: 6,
  august: 7,
  september: 8,
  october: 9,
  november: 10,
  december: 11,
  janvier: 0,
  fevrier: 1,
  mars: 2,
  avril: 3,
  mai: 4,
  juin: 5,
  juillet: 6,
  aout: 7,
  septembre: 8,
  octobre: 9,
  novembre: 10,
  decembre: 11,
};

const NUMBERS: Readonly<Record<string, number>> = {
  a: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  twelve: 12,
  un: 1,
  une: 1,
  deux: 2,
  trois: 3,
  quatre: 4,
  cinq: 5,
  sept: 7,
  huit: 8,
  neuf: 9,
  dix: 10,
  douze: 12,
};

const UNIT_DAYS: Readonly<Record<string, number>> = {
  day: 1,
  days: 1,
  jour: 1,
  jours: 1,
  week: 7,
  weeks: 7,
  semaine: 7,
  semaines: 7,
  month: 30,
  months: 30,
  mois: 30,
};

/** Longer horizons are read as a parsing error, not as a fact. */
const MAX_HORIZON_DAYS = 400;

export const CALENDAR_WORDS: ReadonlySet<string> = new Set([
  ...Object.keys(WEEKDAYS),
  ...Object.keys(MONTHS),
]);

const alternatives = (words: Readonly<Record<string, number>>): string =>
  Object.keys(words).join('|');

export function startOfUtcDay(at: Instant): Instant {
  return (Math.floor(at / MS_PER_DAY) * MS_PER_DAY) as Instant;
}

const PAST_DAY = new RegExp(
  `\\b(?:last (?:${alternatives(WEEKDAYS)})` +
    `|(?:${alternatives(WEEKDAYS)}) (?:dernier|passe)` +
    `|(?:injured|hurt|injury|knock|blesse|blessure|touche)(?: \\w+){0,2} (?:${alternatives(
      WEEKDAYS,
    )}))\\b`,
);
const DAY = new RegExp(`\\b(${alternatives(WEEKDAYS)})\\b`, 'g');

/**
 * The single weekday a sentence points to, as the next such UTC day from the publication day
 * (included). Null when there is none, several, or when it refers to the past.
 */
export function statedDay(
  sentence: string,
  publishedAt: Instant,
): Instant | null {
  const text = normalizeName(sentence);
  if (PAST_DAY.test(text)) return null;
  const days = new Set([...text.matchAll(DAY)].map((m) => WEEKDAYS[m[1]]));
  if (days.size !== 1) return null;
  const [wanted] = days;
  const today = startOfUtcDay(publishedAt);
  const offset = (wanted - new Date(today).getUTCDay() + 7) % 7;
  return (today + offset * MS_PER_DAY) as Instant;
}

const DATE = `(\\d{1,2})(?:st|nd|rd|th|er)? (?:of )?(${alternatives(
  MONTHS,
)})(?: (\\d{4}))?`;
const END_DATE = new RegExp(`\\b(?:until|till|jusqu au) (?:the )?${DATE}\\b`);
const RETURN_DATE = new RegExp(`\\b(?:on|le) (?:the )?${DATE}\\b`);

function futureDate(m: RegExpMatchArray, publishedAt: Instant): Instant | null {
  const day = Number(m[1]);
  const month = MONTHS[m[2]];
  const today = startOfUtcDay(publishedAt);
  const publicationYear = new Date(today).getUTCFullYear();
  const years = m[3] ? [Number(m[3])] : [publicationYear, publicationYear + 1];
  for (const year of years) {
    const at = Date.UTC(year, month, day);
    if (new Date(at).getUTCDate() !== day) continue;
    if (at > publishedAt && at - today <= MAX_HORIZON_DAYS * MS_PER_DAY) {
      return at as Instant;
    }
  }
  return null;
}

/** "back on 12 January": the date at which an absence ends. */
export function returnDate(
  sentence: string,
  publishedAt: Instant,
): Instant | null {
  const m = normalizeName(sentence).match(RETURN_DATE);
  return m ? futureDate(m, publishedAt) : null;
}

const NUMBER = `\\d{1,2}|${alternatives(NUMBERS)}`;
const DURATION = new RegExp(
  `\\b(?:for|next|about|around|least|approximately|pour|pendant|durant|environ|moins|de) ` +
    `(${NUMBER})(?: (?:to|or|a|ou)? ?(?:${NUMBER}))? (${alternatives(
      UNIT_DAYS,
    )})\\b`,
);
/** Time already elapsed ("has been out for three weeks") says nothing about the end. */
const ELAPSED =
  /\b(?:since|depuis|ha(?:s|ve) been (?:out|sidelined|injured|absent|unavailable))\b/;

/** A range ("three to four weeks") keeps its lower bound: a fact never outlives what is certain. */
export function statedEnd(
  sentence: string,
  publishedAt: Instant,
): StatedEnd | null {
  const text = normalizeName(sentence);
  const date = text.match(END_DATE);
  if (date) {
    const at = futureDate(date, publishedAt);
    if (at !== null) return { kind: 'DATE', at };
  }
  const duration = text.match(DURATION);
  if (!duration || ELAPSED.test(text)) return null;
  const count = NUMBERS[duration[1]] ?? Number(duration[1]);
  const days = count * UNIT_DAYS[duration[2]];
  if (days < 1 || days > MAX_HORIZON_DAYS) return null;
  return { kind: 'DURATION', at: (publishedAt + days * MS_PER_DAY) as Instant };
}
