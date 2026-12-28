import { accessSync, constants, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(__dirname, '..');
const unit = (name: string) =>
  readFileSync(join(root, 'deploy/systemd', name), 'utf8').split('\n');

describe('systemd units', () => {
  it('runs the daily script once at a time, for one hour at most', () => {
    const service = unit('football-bet-engine.service');
    expect(service).toContain('Type=oneshot');
    expect(service).toContain('TimeoutStartSec=1h');
    const value = (key: string) =>
      service.find((l) => l.startsWith(`${key}=`))?.slice(key.length + 1) ?? '';
    const script = value('ExecStart').replace(value('WorkingDirectory'), root);
    expect(() => accessSync(script, constants.X_OK)).not.toThrow();
  });

  it('reports every run, without changing its result', () => {
    const line = unit('football-bet-engine.service').find((l) =>
      l.startsWith('ExecStopPost='),
    );
    expect(line).toBe('ExecStopPost=-/opt/football-bet/scripts/notify-run.sh');
    expect(() =>
      accessSync(join(root, 'scripts/notify-run.sh'), constants.X_OK),
    ).not.toThrow();
  });

  it('removes replaced engine images only, by the label set in the CI', () => {
    const lines = unit('football-bet-engine.service').filter((l) =>
      l.startsWith('ExecStartPost='),
    );
    // Without --all: an image with a tag stays.
    expect(lines).toEqual([
      'ExecStartPost=-/usr/bin/docker image prune --force --filter label=org.opencontainers.image.source=https://github.com/NicoCaill13/football-bet',
    ]);
    expect(
      readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8'),
    ).toContain(
      '--label "org.opencontainers.image.source=https://github.com/$GITHUB_REPOSITORY"',
    );
  });

  it('runs at 04:30 and 08:00 UTC, and catches up a missed run', () => {
    const timer = unit('football-bet-engine.timer');
    expect(timer.filter((l) => l.startsWith('OnCalendar='))).toEqual([
      'OnCalendar=*-*-* 04:30:00 UTC',
      'OnCalendar=*-*-* 08:00:00 UTC',
    ]);
    expect(timer).toContain('Persistent=true');
  });
});
