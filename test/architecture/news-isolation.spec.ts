import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import * as ts from 'typescript';

const ROOT = resolve(__dirname, '../..');
const SRC = join(ROOT, 'src');

/** The news modules, and the only entry point allowed to use them. */
const isNews = (file: string): boolean =>
  file.split(sep).includes('news') ||
  file === join(SRC, 'interfaces/cli/news.ts');

function sources(directory: string): string[] {
  return readdirSync(directory, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'))
    .map((f) => join(directory, f));
}

interface Reader {
  readonly exists: (file: string) => boolean;
  readonly read: (file: string) => string;
}
const disk: Reader = {
  exists: existsSync,
  read: (f) => readFileSync(f, 'utf8'),
};

/** Local files imported by a file: import, export from, import() and require(). */
function importsOf(file: string, reader: Reader): string[] {
  const { importedFiles } = ts.preProcessFile(reader.read(file), true, true);
  return importedFiles.flatMap(({ fileName }) => {
    const base = fileName.startsWith('.')
      ? resolve(dirname(file), fileName)
      : fileName.startsWith('src/')
        ? join(ROOT, fileName)
        : null;
    if (base === null) return [];
    return [base, `${base}.ts`, join(base, 'index.ts')].filter(
      (f) => f.endsWith('.ts') && reader.exists(f),
    );
  });
}

/** Import chain from an entry point to a news module, or null. */
function chainToNews(entry: string, reader: Reader): string[] | null {
  const queue = [[entry]];
  const seen = new Set([entry]);
  for (let chain = queue.shift(); chain; chain = queue.shift()) {
    for (const next of importsOf(chain[chain.length - 1], reader)) {
      if (isNews(next)) return [...chain, next];
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push([...chain, next]);
    }
  }
  return null;
}

const show = (chain: string[]): string =>
  chain.map((f) => relative(ROOT, f)).join(' -> ');

describe('news isolation', () => {
  it('no other source file reaches a news module, directly or not', () => {
    const others = sources(SRC).filter((f) => !isNews(f));
    // Workers are started by path, not imported: every file is an entry point.
    expect(others).toContain(join(SRC, 'interfaces/cli/bootstrap-worker.ts'));
    expect(others).toContain(
      join(SRC, 'application/prediction/restitute-predictions.ts'),
    );
    const leaks = others.flatMap((f) => {
      const chain = chainToNews(f, disk);
      return chain ? [show(chain)] : [];
    });
    expect(leaks).toEqual([]);
  });

  it('follows real imports of the production entry point', () => {
    const reached = new Set<string>();
    const visit = (f: string) => {
      if (reached.has(f)) return;
      reached.add(f);
      importsOf(f, disk).forEach(visit);
    };
    visit(join(SRC, 'interfaces/cli/predict-upcoming.ts'));
    expect(reached).toContain(join(SRC, 'domain/model/poisson-fit.ts'));
  });

  it.each([
    ['import', "import { x } from '../news/state';"],
    ['type import', "import type { X } from '../news/state';"],
    ['re-export', "export * from '../news/state';"],
    ['dynamic import', "const x = import('../news/state');"],
    ['require', "const x = require('../news/state');"],
    ['src alias', "import { x } from 'src/domain/news/state';"],
  ])('detects an indirect leak through %s', (_, statement) => {
    const files = new Map([
      [
        join(SRC, 'app/predict.ts'),
        "import { h } from '../domain/model/helper';",
      ],
      [join(SRC, 'domain/model/helper.ts'), statement],
      [join(SRC, 'domain/news/state.ts'), 'export const x = 1;'],
    ]);
    const chain = chainToNews(join(SRC, 'app/predict.ts'), {
      exists: (f) => files.has(f),
      read: (f) => files.get(f) ?? '',
    });
    expect(chain && show(chain)).toBe(
      'src/app/predict.ts -> src/domain/model/helper.ts -> src/domain/news/state.ts',
    );
  });
});
