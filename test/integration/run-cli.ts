import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { requireTestDatabaseUrl } from './engine-test-db';

const ROOT = resolve(__dirname, '../..');

export interface CliRun {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Runs a real engine CLI in its own process against the test database. `cwd` is the directory
 * whose Git state the CLI reads; no .env is loaded and no provider key is inherited.
 */
export function runCli(
  name: string,
  args: readonly string[] = [],
  options: {
    readonly cwd?: string;
    readonly preload?: string;
    readonly env?: Readonly<Record<string, string>>;
  } = {},
): CliRun {
  const run = spawnSync(
    process.execPath,
    [
      '-r',
      require.resolve('ts-node/register/transpile-only'),
      ...(options.preload ? ['-r', options.preload] : []),
      resolve(ROOT, `src/interfaces/cli/${name}.ts`),
      ...args,
    ],
    {
      cwd: options.cwd ?? ROOT,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        TZ: 'UTC',
        TS_NODE_PROJECT: resolve(ROOT, 'tsconfig.json'),
        ENGINE_DATABASE_URL: requireTestDatabaseUrl(),
        ...options.env,
      },
      timeout: 60_000,
    },
  );
  if (run.error) throw run.error;
  return { code: run.status, stdout: run.stdout, stderr: run.stderr };
}
