import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Temporary Git repository standing for the engine checkout in CLI tests. */
export class GitSandbox {
  readonly dir = mkdtempSync(join(tmpdir(), 'engine-cli-'));

  constructor() {
    this.git('init', '--quiet');
    this.git(
      '-c',
      'user.name=test',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '--quiet',
      '--allow-empty',
      '--no-gpg-sign',
      '-m',
      'initial',
    );
  }

  git(...args: string[]): string {
    return execFileSync('git', args, {
      cwd: this.dir,
      encoding: 'utf8',
    }).trim();
  }

  addUntrackedFile(): void {
    writeFileSync(join(this.dir, 'untracked.md'), 'x\n');
  }

  clean(): void {
    this.git('clean', '-fdq');
  }

  remove(): void {
    rmSync(this.dir, { recursive: true, force: true });
  }
}
