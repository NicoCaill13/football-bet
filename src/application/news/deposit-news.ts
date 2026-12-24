import { Deposit, parseDeposit, RawDeposit } from '../../domain/news/deposit';
import { statedDay } from '../../domain/news/calendar-words';
import { decideExpiry } from '../../domain/news/expiry';
import {
  extractFacts,
  isRulesLanguage,
  NEWS_RULES_VERSION,
} from '../../domain/news/extract-facts';
import { linkMatch } from '../../domain/news/match-link';
import { TextRange } from '../../domain/news/news-fact';
import { err, ok, Result } from '../../domain/shared/result';
import {
  Evidence,
  ExtractionStatus,
  IssuerContext,
  NewEvent,
  NewsStore,
  NewsTextStore,
} from './ports';

const MAX_TEXT_BYTES = 256 * 1024;

export interface DepositReport {
  readonly outcome: 'PREVIEW' | 'DEPOSITED' | 'ALREADY_DEPOSITED';
  readonly sha256: string;
  readonly status: ExtractionStatus | null;
  readonly events: readonly NewEvent[];
}

/** Strict UTF-8, byte order mark kept so that offsets stay those of the file. */
function decode(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch {
    return null;
  }
}

function evidenceOf(
  text: string,
  bytes: Uint8Array,
  range: TextRange,
  texts: NewsTextStore,
): Evidence {
  const start = Buffer.byteLength(text.slice(0, range.start));
  const end = start + Buffer.byteLength(text.slice(range.start, range.end));
  return { start, end, sha256: texts.digest(bytes.subarray(start, end)) };
}

function toEvents(
  text: string,
  bytes: Uint8Array,
  deposit: Deposit,
  issuer: IssuerContext,
  texts: NewsTextStore,
): { status: ExtractionStatus; events: NewEvent[] } {
  const { language, publishedAt } = deposit;
  if (!isRulesLanguage(language)) {
    return { status: 'UNSUPPORTED_LANGUAGE', events: [] };
  }
  const facts = extractFacts({
    text,
    language,
    publishedAt,
    issuerNames: issuer.names,
    opponentNames: issuer.matches.flatMap((m) => m.opponentNames),
  });
  const events = facts.map((fact): NewEvent => {
    const sentence = text.slice(fact.evidence.start, fact.evidence.end);
    const day = statedDay(sentence, publishedAt);
    const link = linkMatch({
      sentence,
      document: text,
      day,
      publishedAt,
      matches: issuer.matches,
    });
    const expiry = decideExpiry({
      publishedAt,
      statedEnd: fact.statedEnd,
      linked: link.match,
      day,
      matches: issuer.matches,
    });
    return {
      playerName: fact.playerName,
      category: fact.category,
      status: fact.status,
      evidence: evidenceOf(text, bytes, fact.evidence, texts),
      linkOutcome: link.outcome,
      match: link.match,
      expiresAt: expiry.at,
      expiryRule: expiry.rule,
      expiryQuality: expiry.quality,
    };
  });
  return { status: 'COMPLETED', events };
}

const sameDeposit = (a: Deposit, b: Deposit): boolean =>
  a.publishedAt === b.publishedAt &&
  a.language === b.language &&
  a.sourceKind === b.sourceKind &&
  a.rightsBasis === b.rightsBasis &&
  a.rightsReference === b.rightsReference &&
  a.rightsCheckedOn === b.rightsCheckedOn;

/**
 * Archives one local text and the facts the rules find in it. Observation only: writes the news
 * tables and the text store, nothing else. The same text from another URL or about another club
 * is a separate deposit sharing the same file.
 */
export async function depositNews(deps: {
  readonly store: NewsStore;
  readonly texts: NewsTextStore;
  readonly raw: RawDeposit;
  readonly bytes: Uint8Array;
  /** False: returns what would be archived, for review, and writes nothing. */
  readonly confirmed: boolean;
}): Promise<Result<DepositReport, readonly string[]>> {
  const { store, texts, bytes } = deps;
  const parsed = parseDeposit(deps.raw, await store.databaseNow());
  if (!parsed.ok) return parsed;
  const deposit = parsed.value;
  if (bytes.length > MAX_TEXT_BYTES) return err(['the text exceeds 256 KiB']);
  const text = decode(bytes);
  if (text === null) return err(['the file is not valid UTF-8']);
  if (text.trim() === '') return err(['the text is empty']);

  const sha256 = texts.digest(bytes);
  if ((await store.removalScopes(sha256)).length > 0) {
    return err(['this text was removed: it cannot be deposited again']);
  }
  const issuer = await store.issuerContext(
    deposit.issuerTeamId,
    deposit.publishedAt,
  );
  if (!issuer) return err(['--team does not exist']);

  const known = await store.findDeposit(
    sha256,
    deposit.issuerTeamId,
    deposit.sourceUrl,
  );
  if (known) {
    if (!sameDeposit(known, deposit)) {
      return err(['already deposited with different metadata']);
    }
    if (!deps.confirmed) {
      return ok({
        outcome: 'ALREADY_DEPOSITED',
        sha256,
        status: null,
        events: [],
      });
    }
    // Repairs a lost file; the archived rows are left untouched.
    await texts.put(sha256, bytes);
    return ok({
      outcome: 'ALREADY_DEPOSITED',
      sha256,
      status: null,
      events: [],
    });
  }

  const { status, events } = toEvents(text, bytes, deposit, issuer, texts);
  if (!deps.confirmed) {
    return ok({ outcome: 'PREVIEW', sha256, status, events });
  }
  const created = await texts.put(sha256, bytes);
  try {
    await store.saveDeposit({
      sha256,
      byteSize: bytes.length,
      deposit,
      extractorVersion: NEWS_RULES_VERSION,
      status,
      events,
    });
  } catch (error) {
    // No row refers to a file created by this call: do not leave it behind.
    if (created) await texts.delete(sha256);
    throw error;
  }
  return ok({ outcome: 'DEPOSITED', sha256, status, events });
}
