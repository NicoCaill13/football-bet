import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';
import {
  HistoricalDataSource,
  HistoricalSourceFile,
} from '../../application/ports/historical-data-source';
import { HistoryAnomaly, HistoryRow } from '../../domain/history/history-row';
import { CsvFormatError, parseCsv } from './csv';
import {
  KICKOFF_TIME_ZONE_ASSUMPTION,
  mapHistoryRow,
  ROW_MAPPER_VERSION,
} from './row-mapper';

/** Provider division codes accepted by this adapter (Stage 1 pipeline). */
const ACCEPTED_FILE = /^(F1|SP1|E0|I1|D1)\.csv$/i;

/**
 * Reads football-data.co.uk CSV files already present on the local disk. It never downloads
 * anything. Bytes are hashed as read; text is decoded as UTF-8, with a Latin-1 fallback that is
 * reported as an anomaly instead of being silent.
 */
export class LocalFootballDataCoUkSource implements HistoricalDataSource {
  readonly providerCode = 'FOOTBALL_DATA_CO_UK';
  readonly toolVersion = `${ROW_MAPPER_VERSION}; kickoff timezone: ${KICKOFF_TIME_ZONE_ASSUMPTION}`;

  constructor(private readonly rootDir: string) {}

  async listFiles(): Promise<readonly string[]> {
    const entries = await readdir(this.rootDir, {
      recursive: true,
      withFileTypes: true,
    });
    return entries
      .filter((e) => e.isFile() && ACCEPTED_FILE.test(e.name))
      .map((e) => relative(this.rootDir, join(e.parentPath, e.name)))
      .map((p) => p.split(sep).join('/'))
      .sort();
  }

  async readFile(relativePath: string): Promise<HistoricalSourceFile> {
    const bytes = await readFile(join(this.rootDir, relativePath));
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const anomalies: HistoryAnomaly[] = [];
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      text = new TextDecoder('latin1').decode(bytes);
      anomalies.push({
        line: 0,
        code: 'NOT_UTF8_DECODED_AS_LATIN1',
        detail: relativePath,
      });
    }
    const parentDir = dirname(relativePath);
    const base = {
      relativePath,
      directoryName: parentDir === '.' ? null : basename(parentDir),
      sha256,
      byteSize: bytes.length,
      mediaType: 'text/csv',
    };
    let table;
    try {
      table = parseCsv(text);
    } catch (error) {
      if (!(error instanceof CsvFormatError)) throw error;
      return {
        ...base,
        rows: [],
        anomalies: [
          ...anomalies,
          { line: 0, code: 'CSV_FORMAT_ERROR', detail: error.message },
        ],
      };
    }
    for (const header of table.duplicateHeaders) {
      anomalies.push({ line: 1, code: 'DUPLICATE_HEADER', detail: header });
    }
    const rows: HistoryRow[] = [];
    for (const csvRow of table.rows) {
      const mapped = mapHistoryRow(csvRow);
      if (mapped.ok) {
        rows.push(mapped.value.row);
        anomalies.push(...mapped.value.anomalies);
      } else {
        anomalies.push(mapped.error);
      }
    }
    return { ...base, rows, anomalies };
  }
}
