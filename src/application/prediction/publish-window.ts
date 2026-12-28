import { buildScopeKey } from '../../domain/identity/identity-resolution';
import {
  byKickoff,
  LeagueMatchRecord,
  upcomingDecision,
} from '../../domain/model/information-set';
import { MarketProbabilities } from '../../domain/model/score-matrix';
import { Instant } from '../../domain/shared/instant';
import { AvailabilityMode } from '../../domain/temporal/availability';
import { PublicationPolicy } from '../../domain/temporal/publication';
import { LeagueDataset } from '../ports/league-data-source';
import { PredictionModel } from '../ports/prediction-store';
import { PublicationStore } from '../ports/publication-store';
import { tally } from '../../domain/shared/tally';

export interface CompetitionRun {
  readonly competitionCode: string;
  /** Matches with a latest schedule kicking off in the window. */
  readonly inWindow: number;
  readonly published: number;
  readonly alreadyPublished: number;
  /** Reasons a match in the window got no new prediction (domain, fit or publication). */
  readonly skipped: Readonly<Record<string, number>>;
}

/**
 * Publishes the forecasts of one competition for matches kicking off in (T, windowEndAt]. The
 * pre-match decision is taken before `forecast` is called, and the atomic publication checks
 * lockAt again on the database clock. `forecast` returns a reason when there is no prediction.
 */
export async function publishWindow(input: {
  readonly dataset: LeagueDataset;
  readonly manifestId: string;
  /** "matchId|scheduleVersionId" pairs already published under this manifest. */
  readonly done: ReadonlySet<string>;
  readonly decisionAt: Instant;
  readonly windowEndAt: Instant;
  readonly config: {
    readonly availabilityMode: AvailabilityMode;
    readonly policy: PublicationPolicy;
  };
  readonly publications: PublicationStore;
  readonly model: PredictionModel;
  readonly forecast: (
    target: LeagueMatchRecord,
  ) => MarketProbabilities | string;
}): Promise<CompetitionRun> {
  const { dataset, decisionAt, windowEndAt, config } = input;
  const skipped: Record<string, number> = {};
  const skip = (reason: string) => tally(skipped, reason);
  let published = 0;
  let alreadyPublished = 0;
  const targets = dataset.records
    .filter((r) => {
      const k = r.schedule.scheduledKickoffAt;
      return decisionAt < k && k <= windowEndAt;
    })
    .sort(byKickoff);
  for (const target of targets) {
    if (input.done.has(`${target.matchId}|${target.schedule.versionId}`)) {
      alreadyPublished++;
      continue;
    }
    const decision = upcomingDecision(
      target,
      decisionAt,
      windowEndAt,
      config.availabilityMode,
    );
    if (!decision.ok) {
      skip(decision.reason);
      continue;
    }
    const probabilities = input.forecast(target);
    if (typeof probabilities === 'string') {
      skip(probabilities);
      continue;
    }
    const result = await input.publications.publish(
      {
        manifestId: input.manifestId,
        matchId: target.matchId,
        scheduleVersionId: target.schedule.versionId,
        model: input.model,
        scopeKey: buildScopeKey({
          competition: dataset.competitionCode,
          perimeter: 'PRODUCTION',
        }),
        decisionAt,
        probabilities,
      },
      config.policy,
    );
    if (result.ok) published++;
    else if (result.error === 'ALREADY_PUBLISHED') alreadyPublished++;
    else skip(`PUBLICATION_${result.error}`);
  }
  return {
    competitionCode: dataset.competitionCode,
    inWindow: targets.length,
    published,
    alreadyPublished,
    skipped,
  };
}
