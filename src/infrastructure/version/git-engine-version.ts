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

/**
 * Engine version for a reproducible run: refuses an uncommitted working tree unless allowed
 * (development only; the "-dirty" suffix then marks the outputs as not reproducible).
 */
export function cleanEngineVersion(
  allowDirty: boolean,
  cwd: string = process.cwd(),
): string {
  const version = gitEngineVersion(cwd);
  if (version.endsWith('-dirty') && !allowDirty)
    throw new Error(
      'Uncommitted changes (untracked files included): commit first. Research commands accept --allow-dirty (outputs not reproducible).',
    );
  return version;
}
