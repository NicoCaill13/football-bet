/**
 * Minimal RFC 4180 CSV reader for provider history files. Handles a UTF-8 BOM, CRLF / LF / CR
 * line endings, quoted fields (with "" escapes), blank lines and rows shorter or longer than the
 * header. Columns are addressed by header name, never by position.
 */
export interface CsvRow {
  /** 1-based physical line number of the row start, for anomaly reports. */
  readonly line: number;
  readonly values: ReadonlyMap<string, string>;
  /** Extra cells beyond the header width (trailing empty cells are ignored). */
  readonly extraCells: number;
}

export interface CsvTable {
  readonly header: readonly string[];
  readonly rows: readonly CsvRow[];
  readonly duplicateHeaders: readonly string[];
}

export class CsvFormatError extends Error {}

function splitRecords(text: string): { cells: string[]; line: number }[] {
  const records: { cells: string[]; line: number }[] = [];
  let cells: string[] = [];
  let field = '';
  let inQuotes = false;
  let line = 1;
  let recordLine = 1;
  let i = 0;
  const endRecord = (): void => {
    cells.push(field);
    records.push({ cells, line: recordLine });
    cells = [];
    field = '';
  };
  while (i < text.length) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
      } else {
        if (c === '\n') line += 1;
        field += c;
      }
      i += 1;
      continue;
    }
    if (c === '"' && field.length === 0) {
      inQuotes = true;
    } else if (c === ',') {
      cells.push(field);
      field = '';
    } else if (c === '\r' || c === '\n') {
      endRecord();
      if (c === '\r' && text[i + 1] === '\n') i += 1;
      line += 1;
      recordLine = line;
    } else {
      field += c;
    }
    i += 1;
  }
  if (inQuotes) {
    throw new CsvFormatError(
      `Unterminated quoted field at line ${recordLine}.`,
    );
  }
  if (field.length > 0 || cells.length > 0) {
    endRecord();
  }
  return records;
}

const isBlank = (cells: readonly string[]): boolean =>
  cells.every((c) => c.trim() === '');

export function parseCsv(text: string): CsvTable {
  const withoutBom = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const records = splitRecords(withoutBom).filter((r) => !isBlank(r.cells));
  if (records.length === 0) {
    throw new CsvFormatError('Empty CSV: no header.');
  }
  const rawHeader = records[0].cells.map((h) => h.trim());
  let width = rawHeader.length;
  while (width > 0 && rawHeader[width - 1] === '') width -= 1;
  const header = rawHeader.slice(0, width);
  const seen = new Set<string>();
  const duplicateHeaders: string[] = [];
  for (const h of header) {
    if (h !== '' && seen.has(h)) duplicateHeaders.push(h);
    seen.add(h);
  }
  const rows = records.slice(1).map(({ cells, line }) => {
    const values = new Map<string, string>();
    header.forEach((name, idx) => {
      // First occurrence wins for a duplicated header; the duplicate is reported.
      if (name !== '' && !values.has(name)) {
        values.set(name, (cells[idx] ?? '').trim());
      }
    });
    const extraCells = cells
      .slice(header.length)
      .filter((c) => c.trim() !== '').length;
    return { line, values, extraCells };
  });
  return { header, rows, duplicateHeaders };
}
