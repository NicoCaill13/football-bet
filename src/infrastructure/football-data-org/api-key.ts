/**
 * Reads the football-data.org API key from FOOTBALL_DATA_ORG_API_KEY (local, unversioned .env,
 * loaded by the npm scripts). The key is never printed; errors never contain it.
 */
export function readFootballDataOrgApiKey(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const key = env.FOOTBALL_DATA_ORG_API_KEY?.trim();
  if (key) return key;
  throw new Error(
    'Set FOOTBALL_DATA_ORG_API_KEY in .env (see .env.example); the key is never displayed.',
  );
}
