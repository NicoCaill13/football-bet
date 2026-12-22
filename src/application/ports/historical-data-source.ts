import { HistoryAnomaly, HistoryRow } from '../../domain/history/history-row';

/** One local historical file, already parsed and mapped by its provider adapter. */
export interface HistoricalSourceFile {
  /** Path relative to the source root, e.g. "1920/F1.csv". */
  readonly relativePath: string;
  /** Parent directory name (provider season convention, e.g. "1920"), or null at the root. */
  readonly directoryName: string | null;
  readonly sha256: string;
  readonly byteSize: number;
  readonly mediaType: string;
  readonly rows: readonly HistoryRow[];
  /** Row-level anomalies, and a line-0 anomaly when the whole file could not be parsed. */
  readonly anomalies: readonly HistoryAnomaly[];
}

/** Read-only access to local historical files. Never downloads anything. */
export interface HistoricalDataSource {
  readonly providerCode: string;
  /** Mapper version and documented assumptions, stored on the collection. */
  readonly toolVersion: string;
  /** Relative paths, sorted for a deterministic import order. */
  listFiles(): Promise<readonly string[]>;
  readFile(relativePath: string): Promise<HistoricalSourceFile>;
}
