/**
 * Reads the API-Football key from API_FOOTBALL_KEY (local, unversioned .env, loaded by the npm
 * script). The key is never printed; errors never contain it.
 */
export function readApiFootballKey(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const key = env.API_FOOTBALL_KEY?.trim();
  if (key) return key;
  throw new Error('Set API_FOOTBALL_KEY in .env; the key is never displayed.');
}
