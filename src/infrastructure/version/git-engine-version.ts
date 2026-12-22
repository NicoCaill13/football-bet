import { execFileSync } from 'node:child_process';

/**
 * Engine version for manifests: the Git commit, suffixed with "-dirty" when the working tree
 * has uncommitted changes (the manifest is then not reproducible from the commit alone).
 */
export function gitEngineVersion(cwd: string = process.cwd()): string {
  const run = (args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const commit = run(['rev-parse', 'HEAD']);
  const dirty = run(['status', '--porcelain']).length > 0;
  return dirty ? `${commit}-dirty` : commit;
}
