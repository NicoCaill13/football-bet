import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanEngineVersion, gitEngineVersion } from './git-engine-version';

describe('engine version', () => {
  let dir: string;
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'engine-version-'));
    git('init', '--quiet');
    writeFileSync(join(dir, 'a.txt'), 'a\n');
    git('add', 'a.txt');
    git(
      '-c',
      'user.name=test',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '--quiet',
      '-m',
      'init',
    );
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('is the commit on a clean tree, accepted without --allow-dirty', () => {
    const head = git('rev-parse', 'HEAD');
    expect(gitEngineVersion(dir)).toBe(head);
    expect(cleanEngineVersion(false, dir)).toBe(head);
  });

  it('is the commit of the image when there is no checkout', () => {
    const commit = 'a'.repeat(40);
    expect(gitEngineVersion(tmpdir(), commit)).toBe(commit);
    for (const wrong of ['', 'master', `${commit}-dirty`])
      expect(() => gitEngineVersion(tmpdir(), wrong)).toThrow(/ENGINE_COMMIT/);
  });

  it('refuses an uncommitted tree unless allowed, then marks it dirty', () => {
    writeFileSync(join(dir, 'b.txt'), 'b\n');
    const head = git('rev-parse', 'HEAD');
    expect(() => cleanEngineVersion(false, dir)).toThrow(/Uncommitted/);
    expect(cleanEngineVersion(true, dir)).toBe(`${head}-dirty`);
  });
});
