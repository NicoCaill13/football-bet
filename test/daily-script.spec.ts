import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/** Runs the real script with fake `npm` and `docker` commands first in the PATH. */
describe('scripts/daily.sh', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'daily-'));
    const fake = (name: string, body: string) => {
      writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
      chmodSync(join(dir, name), 0o755);
    };
    fake(
      'npm',
      `echo "$3" >> "${dir}/calls"; [ "$3" != "$FAILING" ] || exit 7`,
    );
    fake('docker', 'exit 9');
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const daily = (env: Record<string, string> = {}) => {
    const run = spawnSync(resolve(__dirname, '../scripts/daily.sh'), {
      encoding: 'utf8',
      env: { PATH: `${dir}:${process.env.PATH}`, ...env },
    });
    const log = join(dir, 'calls');
    const calls = existsSync(log)
      ? readFileSync(log, 'utf8').trim().split('\n')
      : [];
    return { code: run.status, stderr: run.stderr, calls };
  };

  const STEPS = [
    'engine:sync-fixtures',
    'engine:predict-upcoming',
    'engine:report',
  ];

  it('runs sync, predictions and report in order', () => {
    const run = daily();
    expect(run.code).toBe(0);
    expect(run.calls).toEqual(STEPS);
    expect(run.stderr).toContain('no backup');
  });

  it.each(STEPS.map((s, i) => [s, i] as const))(
    'stops when %s fails',
    (step, index) => {
      const run = daily({ FAILING: step });
      expect(run.code).toBe(7);
      expect(run.calls).toEqual(STEPS.slice(0, index + 1));
      expect(run.stderr).toContain('daily: FAILED at');
    },
  );

  it('stops before the sync when the backup fails', () => {
    const run = daily({ ENGINE_BACKUP_DIR: join(dir, 'backups') });
    expect(run.code).not.toBe(0);
    expect(run.calls).toEqual([]);
    expect(run.stderr).toContain('FAILED at backup');
  });
});
