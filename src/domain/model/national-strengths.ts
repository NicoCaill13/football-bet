import { Instant } from '../shared/instant';
import { leagueInformationAt, LeagueTimeline } from './information-set';
import { fitPoisson, PoissonFit } from './poisson-fit';

export interface NationalStrength {
  readonly leagueCode: string;
  /** Centred on the clubs of the division in the season of the match. */
  readonly attack: number;
  readonly defence: number;
  readonly effectiveMatches: number;
}

export type NationalStrengthRejection =
  'LEAGUE_NOT_COVERED' | 'NATIONAL_FIT_FAILED' | 'NEFF_BELOW_MIN';

export interface NationalStrengthsConfig {
  readonly xiPerDay: number;
  readonly nu: number;
  readonly minimumEffectiveSampleSize: number;
}

interface Division {
  readonly teamIds: ReadonlySet<string>;
  readonly index: ReadonlyMap<string, number>;
  readonly fit: () => PoissonFit | null;
}

const mean = (values: readonly number[]): number =>
  values.reduce((s, v) => s + v, 0) / values.length;

/**
 * Club strengths from their national league as known at T. A national fit is centred on every
 * club seen since the start of the history, relegated ones included; league levels are only
 * comparable once strengths are centred on the division of that season, which is done here.
 * The division is read from the schedules known at T, never from the current affiliation.
 */
export class NationalStrengths {
  private readonly divisions = new Map<string, Division>();

  constructor(
    private readonly leagues: readonly {
      readonly code: string;
      readonly timeline: LeagueTimeline;
    }[],
    private readonly config: NationalStrengthsConfig,
  ) {}

  at(
    teamId: string,
    seasonLabel: string,
    decisionAt: Instant,
  ):
    | { readonly ok: true; readonly value: NationalStrength }
    | { readonly ok: false; readonly reason: NationalStrengthRejection } {
    for (const { code, timeline } of this.leagues) {
      const division = this.division(code, timeline, seasonLabel, decisionAt);
      if (!division.teamIds.has(teamId)) continue;
      const fit = division.fit();
      if (!fit) return { ok: false, reason: 'NATIONAL_FIT_FAILED' };
      const i = division.index.get(teamId)!;
      const effectiveMatches = fit.diagnostics.effectiveMatches[i];
      if (effectiveMatches < this.config.minimumEffectiveSampleSize) {
        return { ok: false, reason: 'NEFF_BELOW_MIN' };
      }
      const members = [...division.teamIds].map((t) => division.index.get(t)!);
      return {
        ok: true,
        value: {
          leagueCode: code,
          attack: fit.attack[i] - mean(members.map((m) => fit.attack[m])),
          defence: fit.defence[i] - mean(members.map((m) => fit.defence[m])),
          effectiveMatches,
        },
      };
    }
    return { ok: false, reason: 'LEAGUE_NOT_COVERED' };
  }

  private division(
    code: string,
    timeline: LeagueTimeline,
    seasonLabel: string,
    decisionAt: Instant,
  ): Division {
    const info = leagueInformationAt(
      timeline,
      seasonLabel,
      decisionAt,
      this.config,
    );
    const key = `${code}|${info.key}`;
    const known = this.divisions.get(key);
    if (known) return known;
    const built = info.build();
    let fit: PoissonFit | null | undefined;
    const division: Division = {
      teamIds: new Set(built.seasonTeamIds),
      index: new Map(built.teamIds.map((id, i) => [id, i])),
      fit: () => {
        if (fit === undefined) {
          const r = fitPoisson(built.problem);
          fit = r.ok ? r.value : null;
        }
        return fit;
      },
    };
    this.divisions.set(key, division);
    return division;
  }
}
