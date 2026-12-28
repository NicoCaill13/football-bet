import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(__dirname, '..');

describe('server files', () => {
  it('refuses to run without a server', () => {
    const run = spawnSync(join(root, 'scripts/server-setup.sh'), {
      encoding: 'utf8',
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('usage');
  });

  it('lets nothing into the image unless listed, and no .env', () => {
    const lines = readFileSync(join(root, '.dockerignore'), 'utf8')
      .split('\n')
      .filter((l) => l && !l.startsWith('#'));
    expect(lines[0]).toBe('*');
    expect(lines.filter((l) => /env|git|claude/i.test(l))).toEqual([]);
  });

  it('never publishes the database port outside the server', () => {
    const compose = readFileSync(join(root, 'deploy/compose.yml'), 'utf8');
    expect(compose.match(/ports: .*/g)).toEqual([
      "ports: ['127.0.0.1:55432:5432']",
    ]);
  });
});
