import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { NewsTextStore } from '../../application/news/ports';

const FILE = /^([0-9a-f]{64})\.txt$/;

const isMissing = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  error.code === 'ENOENT';

/** One flat directory of `<sha256>.txt`, readable by its owner only. */
export class FileNewsTextStore implements NewsTextStore {
  private readonly directory: string;

  constructor(directory: string) {
    this.directory = resolve(directory);
    for (let d = this.directory; ; d = dirname(d)) {
      if (existsSync(join(d, '.git'))) {
        throw new Error(
          `News texts must stay out of Git: ${d} is a repository.`,
        );
      }
      if (dirname(d) === d) break;
    }
  }

  digest(bytes: Uint8Array): string {
    return createHash('sha256').update(bytes).digest('hex');
  }

  async read(sha256: string): Promise<Uint8Array | null> {
    try {
      return await readFile(this.path(sha256));
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  async put(sha256: string, bytes: Uint8Array): Promise<boolean> {
    const current = await this.read(sha256);
    if (current !== null) {
      if (this.digest(current) !== sha256) {
        throw new Error(`Stored text ${sha256} is altered: run verify first.`);
      }
      return false;
    }
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const temporary = join(this.directory, `.${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, bytes, { mode: 0o600, flag: 'wx' });
      await rename(temporary, this.path(sha256));
    } finally {
      await rm(temporary, { force: true });
    }
    return true;
  }

  async delete(sha256: string): Promise<boolean> {
    try {
      await rm(this.path(sha256));
      return true;
    } catch (error) {
      if (isMissing(error)) return false;
      throw error;
    }
  }

  async list(): Promise<{ digests: string[]; foreign: string[] }> {
    let names: string[];
    try {
      names = (await readdir(this.directory)).sort();
    } catch (error) {
      if (isMissing(error)) return { digests: [], foreign: [] };
      throw error;
    }
    return {
      digests: names.flatMap((n) => FILE.exec(n)?.[1] ?? []),
      foreign: names.filter((n) => !FILE.test(n)),
    };
  }

  private path(sha256: string): string {
    return join(this.directory, `${sha256}.txt`);
  }
}
