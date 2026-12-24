import { err, ok, Result } from '../../domain/shared/result';
import { NewsStore, NewsTextStore, RemovalReason, RemovalScope } from './ports';

export interface RemovalReport {
  readonly sha256: string;
  readonly scope: RemovalScope;
  readonly fileDeleted: boolean;
}

/**
 * Deletes the stored text, and with TEXT_AND_FACTS every row derived from it. The removal is
 * recorded first: if deleting the file fails, verification reports REMOVAL_INCOMPLETE and the
 * same command finishes the work.
 */
export async function removeNews(deps: {
  readonly store: NewsStore;
  readonly texts: NewsTextStore;
  readonly sha256: string;
  readonly scope: RemovalScope;
  readonly reason: RemovalReason;
}): Promise<Result<RemovalReport, string>> {
  const { store, texts, sha256, scope, reason } = deps;
  if (!/^[0-9a-f]{64}$/.test(sha256)) return err('expected a SHA-256');
  const known =
    (await store.evidenceByDigest()).has(sha256) ||
    (await store.removalScopes(sha256)).length > 0 ||
    (await texts.read(sha256)) !== null;
  if (!known) return err('unknown text');
  await store.recordRemoval(sha256, scope, reason);
  return ok({ sha256, scope, fileDeleted: await texts.delete(sha256) });
}
