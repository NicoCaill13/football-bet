import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/** Runs the real script with a fake `docker` first in the PATH. */
describe('scripts/engine-backup.sh', () => {
  let root: string;
  let dir: string;
  let copy: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'backup-'));
    dir = join(root, 'dumps');
    copy = join(root, 'copy');
    mkdirSync(dir);
    writeFileSync(
      join(root, 'docker'),
      '#!/bin/sh\necho dump; exit "${DOCKER_CODE:-0}"\n',
    );
    chmodSync(join(root, 'docker'), 0o755);
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const backup = (env: Record<string, string> = {}) =>
    spawnSync(resolve(__dirname, '../scripts/engine-backup.sh'), {
      encoding: 'utf8',
      env: {
        PATH: `${root}:${process.env.PATH}`,
        ENGINE_BACKUP_DIR: dir,
        ...env,
      },
    });

  const OLD = [1, 2, 3].map((d) => `engine-2026010${d}T000000Z.dump`);
  const add = (at: string, name: string, checksumOf = name) => {
    const sha = createHash('sha256').update(checksumOf).digest('hex');
    writeFileSync(join(at, name), name);
    writeFileSync(join(at, `${name}.sha256`), `${sha}  ${name}\n`);
  };
  const dumps = (at = dir) =>
    readdirSync(at).filter((f) => f.endsWith('.dump'));

  it('deletes nothing unless asked to', () => {
    OLD.forEach((name) => add(dir, name));
    expect(backup().status).toBe(0);
    expect(dumps()).toHaveLength(4);
  });

  it('keeps the newest valid dumps, with their checksums, in both directories', () => {
    mkdirSync(copy);
    OLD.forEach((name) => [dir, copy].forEach((at) => add(at, name)));
    const run = backup({
      ENGINE_BACKUP_KEEP: '2',
      ENGINE_BACKUP_COPY_DIR: copy,
    });
    expect(run.status).toBe(0);
    for (const at of [dir, copy]) {
      expect(dumps(at)).toHaveLength(2);
      expect(dumps(at)).toContain(OLD[2]);
      expect(existsSync(join(at, `${OLD[2]}.sha256`))).toBe(true);
      expect(existsSync(join(at, `${OLD[1]}.sha256`))).toBe(false);
    }
  });

  it('never deletes the only valid dump', () => {
    expect(backup({ ENGINE_BACKUP_KEEP: '1' }).status).toBe(0);
    expect(dumps()).toHaveLength(1);
  });

  it('neither counts nor deletes a dump without a valid checksum', () => {
    add(dir, OLD[0]);
    add(dir, OLD[1]);
    add(dir, OLD[2], 'another content');
    const run = backup({ ENGINE_BACKUP_KEEP: '2' });
    expect(run.status).toBe(0);
    expect(run.stderr).toContain(`${OLD[2]} has no valid checksum, kept`);
    expect(dumps()).toEqual(expect.arrayContaining([OLD[1], OLD[2]]));
    expect(dumps()).not.toContain(OLD[0]);
  });

  it('leaves every other file alone', () => {
    writeFileSync(join(dir, 'notes.txt'), 'x');
    writeFileSync(join(dir, 'engine-manual.dump'), 'x');
    expect(backup({ ENGINE_BACKUP_KEEP: '1' }).status).toBe(0);
    expect(existsSync(join(dir, 'notes.txt'))).toBe(true);
    expect(existsSync(join(dir, 'engine-manual.dump'))).toBe(true);
  });

  it('deletes nothing when the backup fails', () => {
    OLD.forEach((name) => add(dir, name));
    const run = backup({ ENGINE_BACKUP_KEEP: '1', DOCKER_CODE: '1' });
    expect(run.status).not.toBe(0);
    expect(dumps()).toEqual(OLD);
  });

  it('fails without deleting anything when the copy is impossible, and keeps the dumps', () => {
    OLD.forEach((name) => add(dir, name));
    const run = backup({
      ENGINE_BACKUP_KEEP: '1',
      ENGINE_BACKUP_COPY_DIR: copy,
    });
    expect(run.status).not.toBe(0);
    expect(dumps()).toEqual(OLD);
  });

  it.each(['0', '-1', 'two', '1.5', '08'])(
    'refuses ENGINE_BACKUP_KEEP=%s before any dump',
    (keep) => {
      OLD.forEach((name) => add(dir, name));
      expect(backup({ ENGINE_BACKUP_KEEP: keep }).status).not.toBe(0);
      expect(dumps()).toEqual(OLD);
    },
  );
});
