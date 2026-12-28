import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

/** Refusals only: the installation itself needs a real server. */
describe('scripts/server-setup.sh', () => {
  it.each([[], ['master'], ['adee5fd']])(
    'refuses anything but a full commit hash: %j',
    (...args: string[]) => {
      const run = spawnSync(
        resolve(__dirname, '../scripts/server-setup.sh'),
        args,
        { encoding: 'utf8' },
      );
      expect(run.status).toBe(1);
      expect(run.stderr).toContain('usage');
    },
  );
});
