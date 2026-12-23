/**
 * Evidence-based team candidates between two providers: a provider team is proposed for an
 * internal team only when finished matches agree EXACTLY (same kickoff instant, same score, same
 * home/away role) and the vote is unanimous. This proposes candidates; it never resolves an
 * identity by itself (a human confirms, per spec 2.1).
 */
export const MIN_AGREEING_MATCHES = 3;

export interface ObservedFinished {
  readonly kickoffAt: number;
  readonly homeExternalId: string;
  readonly awayExternalId: string;
  readonly homeGoals: number;
  readonly awayGoals: number;
}

export interface StoredFinished {
  readonly kickoffAt: number;
  readonly homeTeamId: string;
  readonly awayTeamId: string;
  readonly homeGoals: number;
  readonly awayGoals: number;
}

export interface TeamCandidate {
  readonly externalId: string;
  readonly teamId: string;
  readonly agreeingMatches: number;
}

export function proposeTeamCandidates(
  observed: readonly ObservedFinished[],
  stored: readonly StoredFinished[],
  minAgreeing: number = MIN_AGREEING_MATCHES,
): TeamCandidate[] {
  const index = new Map<string, StoredFinished[]>();
  const key = (t: number, h: number, a: number) => `${t}|${h}|${a}`;
  for (const s of stored) {
    const k = key(s.kickoffAt, s.homeGoals, s.awayGoals);
    index.set(k, [...(index.get(k) ?? []), s]);
  }
  const votes = new Map<string, Map<string, number>>();
  const vote = (externalId: string, teamId: string) => {
    const v = votes.get(externalId) ?? new Map<string, number>();
    v.set(teamId, (v.get(teamId) ?? 0) + 1);
    votes.set(externalId, v);
  };
  for (const o of observed) {
    const matches = index.get(key(o.kickoffAt, o.homeGoals, o.awayGoals)) ?? [];
    // Ambiguous slot (several stored matches share instant and score): no vote.
    if (matches.length !== 1) continue;
    vote(o.homeExternalId, matches[0].homeTeamId);
    vote(o.awayExternalId, matches[0].awayTeamId);
  }
  const out: TeamCandidate[] = [];
  for (const [externalId, v] of votes) {
    if (v.size !== 1) continue;
    const [[teamId, n]] = [...v.entries()];
    if (n >= minAgreeing) out.push({ externalId, teamId, agreeingMatches: n });
  }
  return out.sort((a, b) =>
    a.externalId < b.externalId ? -1 : a.externalId > b.externalId ? 1 : 0,
  );
}
