import { Evidence, NewsStore, NewsTextStore } from './ports';

export type TextStatus =
  | 'VERIFIED'
  | 'MISSING'
  | 'ALTERED'
  | 'REMOVED'
  /** Removed on purpose, but the file is there again (e.g. restored from a backup). */
  | 'REMOVAL_INCOMPLETE'
  /** A file that no row refers to. */
  | 'UNREFERENCED';

export interface VerifiedText {
  readonly name: string;
  readonly status: TextStatus;
  /** Quotes that can no longer be checked against their source. */
  readonly unverifiableQuotes: number;
}

/**
 * Compares the database with the stored files. The files are the only copy of the texts:
 * nothing is rebuilt from the database, a missing text stays missing.
 */
export async function verifyNews(deps: {
  readonly store: NewsStore;
  readonly texts: NewsTextStore;
}): Promise<VerifiedText[]> {
  const { store, texts } = deps;
  const documents = await store.evidenceByDigest();
  const removed = new Set(await store.removedDigests());
  const files = await texts.list();

  const check = async (
    sha256: string,
    evidence: readonly Evidence[],
  ): Promise<TextStatus> => {
    const bytes = await texts.read(sha256);
    if (removed.has(sha256)) {
      return bytes === null ? 'REMOVED' : 'REMOVAL_INCOMPLETE';
    }
    if (bytes === null) return 'MISSING';
    if (!documents.has(sha256)) return 'UNREFERENCED';
    const intact =
      texts.digest(bytes) === sha256 &&
      evidence.every(
        (e) =>
          e.end <= bytes.length &&
          texts.digest(bytes.subarray(e.start, e.end)) === e.sha256,
      );
    return intact ? 'VERIFIED' : 'ALTERED';
  };

  const out: VerifiedText[] = [];
  const digests = new Set([...documents.keys(), ...removed, ...files.digests]);
  for (const sha256 of [...digests].sort()) {
    const evidence = documents.get(sha256) ?? [];
    const status = await check(sha256, evidence);
    out.push({
      name: sha256,
      status,
      unverifiableQuotes: status === 'VERIFIED' ? 0 : evidence.length,
    });
  }
  for (const name of files.foreign) {
    out.push({ name, status: 'UNREFERENCED', unverifiableQuotes: 0 });
  }
  return out;
}
