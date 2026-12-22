/**
 * Exact decimal odds as strings. Odds are never converted to floating point before persistence,
 * and two prices are equal only when their normalized decimal strings are equal.
 */
const DECIMAL_ODDS = /^\d{1,6}(\.\d{1,4})?$/;

export type OddsParseError = 'INVALID_ODDS' | 'ODDS_NOT_ABOVE_ONE';

/** Returns the normalized decimal string ("1.50" -> "1.5", "2" -> "2"), or an error. */
export function normalizeDecimalOdds(
  raw: string,
): { ok: true; value: string } | { ok: false; error: OddsParseError } {
  const trimmed = raw.trim();
  if (!DECIMAL_ODDS.test(trimmed)) {
    return { ok: false, error: 'INVALID_ODDS' };
  }
  const [intPart, fracPart = ''] = trimmed.split('.');
  const integer = intPart.replace(/^0+(?=\d)/, '');
  const fraction = fracPart.replace(/0+$/, '');
  const value = fraction.length > 0 ? `${integer}.${fraction}` : integer;
  const aboveOne =
    Number(integer) > 1 || (Number(integer) === 1 && fraction.length > 0);
  return aboveOne
    ? { ok: true, value }
    : { ok: false, error: 'ODDS_NOT_ABOVE_ONE' };
}
