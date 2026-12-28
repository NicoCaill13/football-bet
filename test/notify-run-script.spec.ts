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

const URL = 'https://ping.example/secret-id';

/** Runs the real script with a fake `curl` first in the PATH. */
describe('scripts/notify-run.sh', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'notify-'));
    writeFileSync(
      join(dir, 'curl'),
      `#!/bin/sh\necho "$@" > "${dir}/args"\ncat > "${dir}/config"\necho "failed on ${URL}" >&2\nexit "\${CURL_CODE:-0}"\n`,
    );
    chmodSync(join(dir, 'curl'), 0o755);
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const notify = (env: Record<string, string>) => {
    const run = spawnSync(resolve(__dirname, '../scripts/notify-run.sh'), {
      encoding: 'utf8',
      env: { PATH: `${dir}:${process.env.PATH}`, ...env },
    });
    const read = (name: string) =>
      existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : '';
    return {
      code: run.status,
      output: run.stdout + run.stderr,
      args: read('args'),
      config: read('config'),
    };
  };

  it.each([
    ['success', URL],
    ['exit-code', `${URL}/fail`],
    ['timeout', `${URL}/fail`],
  ])('reports the result "%s"', (SERVICE_RESULT, expected) => {
    const run = notify({ ENGINE_HEALTHCHECK_URL: URL, SERVICE_RESULT });
    expect(run.code).toBe(0);
    expect(run.config).toBe(`url = "${expected}"\n`);
  });

  it('never takes an unknown result for a success', () => {
    const run = notify({ ENGINE_HEALTHCHECK_URL: URL });
    expect(run.config).toContain('/fail');
  });

  it('keeps the address out of the output and of the arguments', () => {
    for (const CURL_CODE of ['0', '6']) {
      const run = notify({
        ENGINE_HEALTHCHECK_URL: URL,
        SERVICE_RESULT: 'success',
        CURL_CODE,
      });
      expect(run.output + run.args).not.toContain('secret-id');
    }
  });

  it('says when the signal could not be sent', () => {
    const run = notify({
      ENGINE_HEALTHCHECK_URL: URL,
      SERVICE_RESULT: 'success',
      CURL_CODE: '6',
    });
    expect(run.code).toBe(1);
    expect(run.output).toContain('signal not sent');
  });

  it('sends nothing without an address, and refuses an unencrypted one', () => {
    const none = notify({ SERVICE_RESULT: 'success' });
    expect([none.code, none.args]).toEqual([0, '']);
    expect(none.output).toContain('ENGINE_HEALTHCHECK_URL is not set');
    const http = notify({ ENGINE_HEALTHCHECK_URL: 'http://ping.example/x' });
    expect([http.code, http.args]).toEqual([1, '']);
  });
});
