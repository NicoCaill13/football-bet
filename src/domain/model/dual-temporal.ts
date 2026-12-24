import { PoissonStrengths } from './poisson-fit';

export const DUAL_TEMPORAL_VERSION = 'poisson-dual-temporal-v1';

/**
 * Dual time scale (spec 4): every log-linear parameter is blended,
 * f = (1 - eta) f_long + eta f_short, between two Poisson fits of the SAME information set
 * (same admitted matches and team list) that differ only by their decay half-life. Both fits
 * are sum-to-zero (Helmert basis), so the blend stays identifiable. eta = 0 returns the long fit
 * exactly, which keeps the single-scale champion as the built-in reference.
 */
export function blendStrengths(
  long: PoissonStrengths,
  short: PoissonStrengths,
  eta: number,
): PoissonStrengths {
  if (!(eta >= 0 && eta <= 1)) throw new Error('eta must be in [0, 1].');
  if (long.attack.length !== short.attack.length) {
    throw new Error('Fits must share the same team list.');
  }
  if (eta === 0) return long;
  const mix = (a: number, b: number) => (1 - eta) * a + eta * b;
  const attack = new Float64Array(long.attack.length);
  const defence = new Float64Array(long.defence.length);
  for (let i = 0; i < attack.length; i++) {
    attack[i] = mix(long.attack[i], short.attack[i]);
    defence[i] = mix(long.defence[i], short.defence[i]);
  }
  return {
    mu: mix(long.mu, short.mu),
    gamma: mix(long.gamma, short.gamma),
    attack,
    defence,
  };
}
