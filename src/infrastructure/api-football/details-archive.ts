import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { DetailsFile } from '../../application/ports/match-details-store';
import { ApiFootballClient, CallBudgetError } from './api-client';
import { mapDetails } from './details-mapper';
import { finishedFixtureId } from './fixture-mapper';

const FILE = /^(\d+)\.json$/;

export interface DetailsCoverage {
  readonly archived: number;
  /** Fixtures with an xG value for both teams. */
  readonly withTeamXg: number;
}

/**
 * Raw details of finished fixtures (events, statistics, line-ups, players), one file per fixture:
 * `<directory>/<league>-<season>/<fixture id>.json`. Files are written once and never replaced,
 * so an interrupted run resumes where it stopped. Kept outside any Git repository.
 */
export class DetailsArchive {
  private readonly directory: string;

  constructor(directory: string) {
    this.directory = resolve(directory);
    for (let d = this.directory; ; d = dirname(d)) {
      if (existsSync(join(d, '.git')))
        throw new Error(
          'The details directory must be outside any Git repository.',
        );
      if (d === dirname(d)) break;
    }
  }

  /** Fixtures not archived yet, in the given order. */
  async missing(season: string, ids: readonly string[]): Promise<string[]> {
    const archived = new Set(await this.archivedIds(season));
    return ids.filter((id) => !archived.has(id));
  }

  /**
   * Downloads the missing fixtures. A spent budget or a provider failure stops the season and
   * is returned: what is already archived stays valid.
   */
  async download(
    client: ApiFootballClient,
    season: string,
    ids: readonly string[],
    group: number,
  ): Promise<string | null> {
    const missing = await this.missing(season, ids);
    for (let i = 0; i < missing.length; i += group) {
      const asked = missing.slice(i, i + group);
      try {
        const { items } = await client.get({
          kind: 'details',
          fixtureIds: asked,
        });
        const collectedAt = new Date().toISOString();
        for (const item of items) {
          const id = finishedFixtureId(item);
          // Only finished matches that were asked for: never one in play.
          if (id !== null && asked.includes(id))
            await this.put(season, id, { collectedAt, item });
        }
      } catch (error) {
        if (error instanceof CallBudgetError) return error.message;
        return error instanceof Error ? error.message : String(error);
      }
    }
    return null;
  }

  /** Archived "<league>-<season>" folders. */
  async seasons(): Promise<string[]> {
    if (!existsSync(this.directory)) return [];
    return (await readdir(this.directory))
      .filter((name) => /^\d+-\d{4}$/.test(name))
      .sort();
  }

  /** Every file of a season, mapped. An unreadable file stops the reading. */
  async read(season: string): Promise<DetailsFile[]> {
    const files: DetailsFile[] = [];
    for (const id of (await this.archivedIds(season)).sort()) {
      const name = `${season}/${id}.json`;
      const body = await readFile(join(this.directory, name));
      try {
        const details = mapDetails(JSON.parse(body.toString('utf8')));
        if (details.externalMatchId !== id)
          throw new Error('Not the fixture of its name.');
        files.push({
          name,
          sha256: createHash('sha256').update(body).digest('hex'),
          byteSize: body.byteLength,
          details,
        });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(`${name}: ${reason}`);
      }
    }
    return files;
  }

  async coverage(season: string): Promise<DetailsCoverage> {
    const ids = await this.archivedIds(season);
    let withTeamXg = 0;
    for (const id of ids) {
      const file = join(this.directory, season, `${id}.json`);
      if (hasTeamXg(JSON.parse(await readFile(file, 'utf8')))) withTeamXg += 1;
    }
    return { archived: ids.length, withTeamXg };
  }

  private async archivedIds(season: string): Promise<string[]> {
    const directory = join(this.directory, season);
    if (!existsSync(directory)) return [];
    return (await readdir(directory))
      .map((name) => FILE.exec(name)?.[1])
      .filter((id) => id !== undefined);
  }

  private async put(season: string, id: string, content: object) {
    const directory = join(this.directory, season);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temporary = join(directory, `.${randomUUID()}.tmp`);
    await writeFile(temporary, JSON.stringify(content), { mode: 0o600 });
    await rename(temporary, join(directory, `${id}.json`));
  }
}

/** True when both teams have a numeric expected_goals statistic. Absent is never zero. */
function hasTeamXg(content: {
  item?: {
    statistics?: { statistics?: { type?: string; value?: unknown }[] }[];
  };
}): boolean {
  const teams = content.item?.statistics ?? [];
  return (
    teams.length === 2 &&
    teams.every((t) => {
      const value = t.statistics?.find(
        (s) => s.type === 'expected_goals',
      )?.value;
      return (
        value !== null &&
        value !== undefined &&
        value !== '' &&
        Number.isFinite(Number(value))
      );
    })
  );
}
