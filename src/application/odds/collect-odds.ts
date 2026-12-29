import {
  Instant,
  instantFromEpochMs,
  MS_PER_DAY,
  toIso,
} from '../../domain/shared/instant';
import { checkPublicationAdmissibility } from '../../domain/temporal/lock';
import {
  OddsQuote,
  OddsTarget,
  PreMatchOddsSource,
  PreMatchOddsStore,
} from '../ports/pre-match-odds';

/** The five championships. No UCL: the provider declares no odds for it. */
export const ODDS_COMPETITIONS = ['L1', 'LL', 'PL', 'SA', 'BUN'] as const;

export type OddsOutcome =
  | {
      readonly kind: 'STORED' | 'UNCHANGED';
      readonly sourceUpdatedAt: Instant;
      readonly collectedAt: Instant;
      readonly quotes: readonly OddsQuote[];
      readonly missing: readonly string[];
    }
  | {
      readonly kind:
        | 'NO_ODDS'
        /** Lock reached before the answer was received or written. */
        | 'LOCKED'
        /** Not announced as "not started" by the provider on these days. */
        | 'NOT_ANNOUNCED'
        | 'KICKOFF_DISAGREES'
        | 'CLUB_NOT_LINKED'
        | 'UPDATE_IN_FUTURE'
        | 'UNREADABLE'
        /** The run stopped earlier: budget spent, call refused or provider down. */
        | 'NOT_READ';
      readonly detail?: string;
    };

export interface OddsRun {
  readonly results: readonly {
    readonly target: OddsTarget;
    readonly outcome: OddsOutcome;
  }[];
  /** Cause of an early stop, or null. */
  readonly stoppedBy: string | null;
}

/**
 * One reading of the matches of today and tomorrow (UTC) still before their lock. The kickoff held
 * by the engine decides: a match whose kickoff differs at the provider is skipped. The first
 * failed call stops the run, so that a refused quota is never hammered.
 */
export async function collectOdds(deps: {
  readonly source: PreMatchOddsSource;
  readonly store: PreMatchOddsStore;
  readonly now: () => Promise<Instant>;
  readonly providerCode: string;
  readonly toolVersion: string;
}): Promise<OddsRun> {
  const { source, store, now, providerCode, toolVersion } = deps;
  const start = await now();
  const today = instantFromEpochMs(start - (start % MS_PER_DAY));
  const targets = (
    await store.targets({
      providerCode,
      competitionCodes: ODDS_COMPETITIONS,
      from: today,
      to: instantFromEpochMs(today + 2 * MS_PER_DAY),
    })
  ).filter((t) => checkPublicationAdmissibility(t.schedule, start).ok);

  // No call at all on a day without a match.
  const days = [
    ...new Set(
      targets.map((t) => toIso(t.schedule.scheduledKickoffAt).slice(0, 10)),
    ),
  ];
  const announced = new Map<string, { id: string; kickoffAt: Instant }>();
  for (const day of days)
    for (const f of await source.notStarted(day))
      announced.set(
        `${f.competitionCode} ${f.homeExternalId} ${f.awayExternalId}`,
        { id: f.externalId, kickoffAt: f.kickoffAt },
      );

  let stoppedBy: string | null = null;
  const read = async (target: OddsTarget): Promise<OddsOutcome> => {
    if (target.homeExternalId === null || target.awayExternalId === null)
      return { kind: 'CLUB_NOT_LINKED' };
    const fixture = announced.get(
      `${target.competitionCode} ${target.homeExternalId} ${target.awayExternalId}`,
    );
    if (!fixture) return { kind: 'NOT_ANNOUNCED' };
    if (fixture.kickoffAt !== target.schedule.scheduledKickoffAt)
      return {
        kind: 'KICKOFF_DISAGREES',
        detail: `provider ${toIso(fixture.kickoffAt)}`,
      };
    if (stoppedBy !== null) return { kind: 'NOT_READ' };
    if (!checkPublicationAdmissibility(target.schedule, await now()).ok)
      return { kind: 'LOCKED' };

    let answer: Awaited<ReturnType<PreMatchOddsSource['odds']>>;
    try {
      answer = await source.odds(fixture.id, now);
    } catch (error) {
      stoppedBy = error instanceof Error ? error.message : String(error);
      return { kind: 'NOT_READ' };
    }
    const { collectedAt } = answer;
    if (!checkPublicationAdmissibility(target.schedule, collectedAt).ok)
      return { kind: 'LOCKED' };
    let reading: ReturnType<typeof answer.read>;
    try {
      reading = answer.read();
    } catch (error) {
      return {
        kind: 'UNREADABLE',
        detail: error instanceof Error ? error.message : String(error),
      };
    }
    const { odds } = reading;
    if (odds === null || odds.quotes.length === 0) return { kind: 'NO_ODDS' };
    if (odds.sourceUpdatedAt > collectedAt)
      return {
        kind: 'UPDATE_IN_FUTURE',
        detail: toIso(odds.sourceUpdatedAt),
      };
    const kind = await store.store({
      providerCode,
      toolVersion,
      matchId: target.matchId,
      collectedAt,
      reading,
    });
    return kind === 'LOCKED' ? { kind } : { kind, collectedAt, ...odds };
  };

  const results: { target: OddsTarget; outcome: OddsOutcome }[] = [];
  for (const target of targets)
    results.push({ target, outcome: await read(target) });
  return { results, stoppedBy };
}
