import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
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
    fake(
      'docker',
      `echo docker >> "${dir}/calls"; echo dump; exit "\${DOCKER_CODE:-9}"`,
    );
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

  const backup = () => ({ ENGINE_BACKUP_DIR: join(dir, 'backups') });
  // The backup script calls docker twice: the dump, then its verification.
  const DUMP = ['docker', 'docker'];

  it('backs up after the predictions and before the report', () => {
    const run = daily({ ...backup(), DOCKER_CODE: '0' });
    expect(run.code).toBe(0);
    expect(run.calls).toEqual([STEPS[0], STEPS[1], ...DUMP, STEPS[2]]);
  });

  it('still backs up when the predictions fail, then stops', () => {
    const run = daily({ ...backup(), DOCKER_CODE: '0', FAILING: STEPS[1] });
    expect(run.code).toBe(7);
    expect(run.calls).toEqual([STEPS[0], STEPS[1], ...DUMP]);
    expect(run.stderr).toContain('FAILED at predict');
  });

  describe('odds', () => {
    const at = (hour: string) => {
      writeFileSync(
        join(dir, 'date'),
        `#!/bin/sh\n[ "$2" = "+%H" ] && echo ${hour} || echo now\n`,
      );
      chmodSync(join(dir, 'date'), 0o755);
      return { ...backup(), DOCKER_CODE: '0', API_FOOTBALL_KEY: 'secret-key' };
    };
    const ODDS = 'engine:collect-odds';

    it('reads them after the backup, in the 08:00 run only', () => {
      const run = daily(at('08'));
      expect(run.code).toBe(0);
      expect(run.calls).toEqual([STEPS[0], STEPS[1], ...DUMP, ODDS, STEPS[2]]);
      rmSync(join(dir, 'calls'));
      expect(daily(at('04')).calls).not.toContain(ODDS);
    });

    it('does nothing without the provider key', () => {
      expect(daily({ ...at('08'), API_FOOTBALL_KEY: '' }).calls).not.toContain(
        ODDS,
      );
    });

    it('raises a failure at the end only, without the key', () => {
      const run = daily({ ...at('09'), FAILING: ODDS });
      expect(run.code).toBe(7);
      expect(run.calls[run.calls.length - 1]).toBe(STEPS[2]);
      expect(run.stderr).toContain('FAILED at odds');
      expect(run.stderr).not.toContain('secret-key');
    });

    it('still reads them when the predictions fail', () => {
      const run = daily({ ...at('08'), FAILING: STEPS[1] });
      expect(run.calls[run.calls.length - 1]).toBe(ODDS);
      expect(run.stderr).toContain('FAILED at predict');
    });
  });

  it('runs the published image when compose.yml is there', () => {
    mkdirSync(join(dir, 'scripts'));
    copyFileSync(
      resolve(__dirname, '../scripts/daily.sh'),
      join(dir, 'scripts/daily.sh'),
    );
    writeFileSync(join(dir, 'compose.yml'), '');
    writeFileSync(
      join(dir, 'docker'),
      `#!/bin/sh\necho "$*" >> "${dir}/calls"\n`,
    );
    const run = spawnSync(join(dir, 'scripts/daily.sh'), {
      encoding: 'utf8',
      env: { PATH: `${dir}:${process.env.PATH}` },
    });
    expect(run.status).toBe(0);
    expect(readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n')).toEqual(
      ['sync-fixtures', 'predict-upcoming', 'report'].map(
        (c) => `compose run --rm -T engine node dist/interfaces/cli/${c}.js`,
      ),
    );
  });

  it('stops before the report when the backup fails', () => {
    const run = daily(backup());
    expect(run.code).not.toBe(0);
    expect(run.calls).toEqual([STEPS[0], STEPS[1], 'docker']);
    expect(run.stderr).toContain('FAILED at backup');
  });
});
