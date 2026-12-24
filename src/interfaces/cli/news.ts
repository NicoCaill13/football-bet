import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { PrismaClient } from '.prisma/engine-client';
import { depositNews } from '../../application/news/deposit-news';
import { REMOVAL_REASONS } from '../../application/news/ports';
import { removeNews } from '../../application/news/remove-news';
import { reportNews } from '../../application/news/report-news';
import { verifyNews } from '../../application/news/verify-news';
import { parseInstant, toIso } from '../../domain/shared/instant';
import { FileNewsTextStore } from '../../infrastructure/news/file-news-text-store';
import { PrismaNewsStore } from '../../infrastructure/news/prisma-news-store';

const USAGE = `News archive, observation only: never read by predictions, backtests or restitution.
  engine:news-deposit -- --find-team "<club name or part of it, whole words>"
  engine:news-deposit -- --store <dir> --file <text.txt> --team <uuid> --url <https url>
      --published-at <ISO-8601 with zone> --language fr --source CLUB_STATEMENT|LEAGUE_STATEMENT
      --rights OWN_NOTE
      --rights TERMS_ALLOW|WRITTEN_PERMISSION --rights-reference <terms url or permission>
      --rights-checked-on YYYY-MM-DD
      [--confirm]   without it: shows the facts to review, writes nothing
  engine:news-verify  -- --store <dir>
  engine:news-remove  -- --store <dir> --sha256 <digest> --reason RIGHTS|PRIVACY|MISTAKE
      [--with-facts] --confirm
  engine:news-report  -- [--at <ISO-8601 with zone>]
<dir> must be outside any Git repository. Requires ENGINE_DATABASE_URL. No network access.`;

const out = (s: string) => process.stdout.write(`${s}\n`);

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      store: { type: 'string' },
      file: { type: 'string' },
      'find-team': { type: 'string' },
      team: { type: 'string' },
      url: { type: 'string' },
      'published-at': { type: 'string' },
      language: { type: 'string' },
      source: { type: 'string' },
      rights: { type: 'string' },
      'rights-reference': { type: 'string' },
      'rights-checked-on': { type: 'string' },
      sha256: { type: 'string' },
      reason: { type: 'string' },
      'with-facts': { type: 'boolean', default: false },
      confirm: { type: 'boolean', default: false },
      at: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  });
  const [command] = positionals;
  if (
    values.help ||
    positionals.length !== 1 ||
    !['deposit', 'verify', 'remove', 'report'].includes(command)
  ) {
    out(USAGE);
    process.exitCode = values.help ? 0 : 2;
    return;
  }
  if (!process.env.ENGINE_DATABASE_URL) {
    throw new Error('ENGINE_DATABASE_URL is required.');
  }
  const textStore = () => {
    if (!values.store) throw new Error('--store <dir> is required.');
    return new FileNewsTextStore(values.store);
  };
  const prisma = new PrismaClient();
  try {
    const store = new PrismaNewsStore(prisma);
    if (command === 'deposit' && values['find-team'] !== undefined) {
      const teams = await store.teamsNamed(values['find-team']);
      for (const t of teams) out(`${t.id}  ${t.name}`);
      out(`${teams.length} club(s). Pass the right one with --team.`);
    } else if (command === 'deposit') {
      if (!values.file) throw new Error('--file is required.');
      const bytes = await readFile(values.file);
      const result = await depositNews({
        store,
        texts: textStore(),
        confirmed: values.confirm,
        bytes,
        raw: {
          team: values.team,
          url: values.url,
          publishedAt: values['published-at'],
          language: values.language,
          source: values.source,
          rights: values.rights,
          rightsReference: values['rights-reference'],
          rightsCheckedOn: values['rights-checked-on'],
        },
      });
      if (!result.ok) throw new Error(result.error.join('\n'));
      const { outcome, sha256, status, events } = result.value;
      out(`${outcome} ${sha256}${status ? ` ${status}` : ''}`);
      for (const e of events) {
        out(
          `- ${e.playerName}: ${e.status} ${e.category}, expires ${toIso(e.expiresAt)} (${e.expiryRule}), match ${e.linkOutcome}`,
        );
        out(
          `    "${bytes.subarray(e.evidence.start, e.evidence.end).toString()}"`,
        );
      }
      out(
        values.confirm
          ? `The original file ${values.file} is left in place.`
          : 'Nothing written. Check every fact against its quote, then add --confirm.',
      );
    } else if (command === 'verify') {
      const texts = await verifyNews({ store, texts: textStore() });
      for (const t of texts) {
        out(
          `${t.status.padEnd(18)} ${t.name}${
            t.unverifiableQuotes > 0
              ? `  ${t.unverifiableQuotes} quote(s) no longer verifiable`
              : ''
          }`,
        );
      }
      const sound = texts.every(
        (t) => t.status === 'VERIFIED' || t.status === 'REMOVED',
      );
      out(`${texts.length} text(s), ${sound ? 'nothing to fix' : 'TO FIX'}`);
      if (!sound) process.exitCode = 1;
    } else if (command === 'remove') {
      const reason = REMOVAL_REASONS.find((r) => r === values.reason);
      if (!reason) {
        throw new Error(`--reason expects ${REMOVAL_REASONS.join(', ')}.`);
      }
      if (!values.confirm) {
        const urls = await store.depositUrls(values.sha256 ?? '');
        for (const url of urls) out(`- ${url}`);
        throw new Error(
          `Nothing removed. ${urls.length} deposit(s) share this text and are all concerned. Removal is permanent: add --confirm.`,
        );
      }
      const result = await removeNews({
        store,
        texts: textStore(),
        sha256: values.sha256 ?? '',
        scope: values['with-facts'] ? 'TEXT_AND_FACTS' : 'TEXT_ONLY',
        reason,
      });
      if (!result.ok) throw new Error(`Nothing removed: ${result.error}.`);
      const { sha256, scope, fileDeleted } = result.value;
      out(
        `${scope} ${sha256}: file ${fileDeleted ? 'deleted' : 'was absent'}.`,
      );
      out(
        'Not reached by this command: the original you deposited, database dumps and copies of the store.',
      );
    } else {
      const at = values.at === undefined ? undefined : parseInstant(values.at);
      if (at && !at.ok) throw new Error('--at expects ISO-8601 with a zone.');
      const report = await reportNews(store, at?.value);
      out(JSON.stringify({ ...report, at: toIso(report.at) }, null, 2));
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
