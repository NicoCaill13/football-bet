import {
  CAPTURED_OUTCOMES,
  EXCLUSION_CAUSES,
} from '../bootstrap/run-bootstrap';
import { SimulationEntry } from '../simulation/run-fixed-unit';
import { JsonValue } from './json-value';

/** Part of a bootstrap report read back by the simulation. */
export interface BootstrapReportDto {
  readonly version: string;
  readonly engineVersion: string;
  readonly resultSha256: string;
  readonly predictions: readonly SimulationEntry[];
}

export function parseBootstrapReport(text: string): BootstrapReportDto {
  const report = JsonValue.parse(text, 'bootstrap report');
  return {
    version: report.field('version').string(),
    engineVersion: report.field('provenance').field('engineVersion').string(),
    resultSha256: report.field('resultSha256').string(),
    predictions: report.field('predictions').array(simulationEntry),
  };
}

function simulationEntry(entry: JsonValue): SimulationEntry {
  const successes = entry.field('successes').optional((v) => v.number());
  const exclusions = entry.field('exclusions').optional((causes) =>
    Object.fromEntries(
      EXCLUSION_CAUSES.flatMap((cause) => {
        const n = causes.field(cause).optional((v) => v.number());
        return n === undefined ? [] : [[cause, n]];
      }),
    ),
  );
  return {
    matchId: entry.field('matchId').string(),
    competition: entry.field('competition').string(),
    kickoffAt: entry.field('kickoffAt').number(),
    homeGoals: entry.field('homeGoals').number(),
    awayGoals: entry.field('awayGoals').number(),
    probabilities: perOutcome(entry.field('probabilities'), (v) => v.number()),
    prudent: perOutcome(entry.field('prudent'), (v) =>
      v.nullable((p) => p.number()),
    ),
    ...(successes === undefined ? {} : { successes }),
    ...(exclusions === undefined ? {} : { exclusions }),
  };
}

/** One value per captured outcome, in the same order: a shorter array would shift the markets. */
const perOutcome = <T>(values: JsonValue, read: (v: JsonValue) => T): T[] => {
  const out = values.array(read);
  if (out.length !== CAPTURED_OUTCOMES.length)
    throw new Error(
      `bootstrap report: expected ${CAPTURED_OUTCOMES.length} outcomes per match, got ${out.length}.`,
    );
  return out;
};
