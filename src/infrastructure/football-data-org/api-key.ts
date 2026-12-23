import { readFileSync } from 'node:fs';

/**
 * Reads the football-data.org API key from FOOTBALL_DATA_ORG_API_KEY, or from the file named by
 * FOOTBALL_DATA_ORG_API_KEY_FILE (outside the repository). The key is never printed; errors
 * never contain it.
 */
export function readFootballDataOrgApiKey(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const direct = env.FOOTBALL_DATA_ORG_API_KEY?.trim();
  if (direct) return direct;
  const file = env.FOOTBALL_DATA_ORG_API_KEY_FILE;
  if (file) {
    const fromFile = readFileSync(file, 'utf8').trim();
    if (fromFile) return fromFile;
    throw new Error('FOOTBALL_DATA_ORG_API_KEY_FILE points to an empty file.');
  }
  throw new Error(
    'Set FOOTBALL_DATA_ORG_API_KEY or FOOTBALL_DATA_ORG_API_KEY_FILE (key never displayed).',
  );
}
