import { TeamId } from '../shared/ids';
import {
  CivilDate,
  Instant,
  instantFromUtcFields,
  parseInstant,
} from '../shared/instant';
import { err, ok, Result } from '../shared/result';

export const RIGHTS_BASES = [
  'OWN_NOTE',
  'TERMS_ALLOW',
  'WRITTEN_PERMISSION',
] as const;
export type RightsBasis = (typeof RIGHTS_BASES)[number];

export const SOURCE_KINDS = ['CLUB_STATEMENT', 'LEAGUE_STATEMENT'] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

/** Publishers whose public terms refuse this use: their text is never deposited, notes only. */
const REFUSED_HOSTS = [
  'bbc.co.uk',
  'bbc.com',
  'theguardian.com',
  'uefa.com',
] as const;

/** Raw option values, as typed on the command line. */
export interface RawDeposit {
  readonly team?: string;
  readonly url?: string;
  readonly publishedAt?: string;
  readonly language?: string;
  readonly source?: string;
  readonly rights?: string;
  readonly rightsReference?: string;
  readonly rightsCheckedOn?: string;
}

export interface Deposit {
  /** Internal identity given explicitly by a person: no name is ever resolved here. */
  readonly issuerTeamId: TeamId;
  readonly sourceUrl: string;
  readonly publishedAt: Instant;
  readonly language: string;
  readonly sourceKind: SourceKind;
  readonly rightsBasis: RightsBasis;
  readonly rightsReference: string | null;
  /** Day the terms were read, or the permission granted (00:00 UTC). */
  readonly rightsCheckedOn: Instant | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseDay(value: string | undefined): Instant | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? '');
  if (!m) return null;
  const date: CivilDate = {
    year: Number(m[1]),
    month: Number(m[2]),
    day: Number(m[3]),
  };
  const at = instantFromUtcFields({
    ...date,
    hour: 0,
    minute: 0,
    second: 0,
    millisecond: 0,
  });
  return at.ok ? at.value : null;
}

function parseHttpsUrl(value: string | undefined): URL | null {
  if (!value || !URL.canParse(value)) return null;
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.password
    ? url
    : null;
}

const oneOf = <T extends string>(
  values: readonly T[],
  value: string | undefined,
): T | undefined => values.find((v) => v === value);

/** Validates every option and returns all problems at once. */
export function parseDeposit(
  raw: RawDeposit,
  now: Instant,
): Result<Deposit, readonly string[]> {
  const problems: string[] = [];
  const url = parseHttpsUrl(raw.url);
  const published = parseInstant(raw.publishedAt ?? '');
  const sourceKind = oneOf(SOURCE_KINDS, raw.source);
  const rightsBasis = oneOf(RIGHTS_BASES, raw.rights);
  const checkedOn = parseDay(raw.rightsCheckedOn);

  if (!UUID.test(raw.team ?? '')) problems.push('--team expects a team uuid');
  if (!url) problems.push('--url expects an https URL without credentials');
  if (!published.ok) {
    problems.push('--published-at expects ISO-8601 with a time zone');
  } else if (published.value > now) {
    problems.push('--published-at is in the future');
  }
  if (!/^[a-z]{2}$/.test(raw.language ?? '')) {
    problems.push('--language expects two lowercase letters, e.g. fr');
  }
  if (!sourceKind) {
    problems.push(`--source expects one of ${SOURCE_KINDS.join(', ')}`);
  }
  if (!rightsBasis) {
    problems.push(`--rights expects one of ${RIGHTS_BASES.join(', ')}`);
  } else if (rightsBasis !== 'OWN_NOTE') {
    if (!raw.rightsReference?.trim()) {
      problems.push(`--rights-reference is required with ${rightsBasis}`);
    }
    if (checkedOn === null || checkedOn > now) {
      problems.push(
        `--rights-checked-on expects a past day (YYYY-MM-DD) with ${rightsBasis}`,
      );
    }
    const host = url?.hostname;
    if (
      host &&
      REFUSED_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))
    ) {
      problems.push(`${host} refuses this use: only OWN_NOTE is accepted`);
    }
  }
  if (
    problems.length > 0 ||
    !url ||
    !published.ok ||
    !sourceKind ||
    !rightsBasis
  ) {
    return err(problems);
  }
  const own = rightsBasis === 'OWN_NOTE';
  return ok({
    issuerTeamId: (raw.team ?? '').toLowerCase() as TeamId,
    sourceUrl: url.href,
    publishedAt: published.value,
    language: raw.language ?? '',
    sourceKind,
    rightsBasis,
    rightsReference: own ? null : (raw.rightsReference?.trim() ?? null),
    rightsCheckedOn: own ? null : checkedOn,
  });
}
