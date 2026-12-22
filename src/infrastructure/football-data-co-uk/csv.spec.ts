import { CsvFormatError, parseCsv } from './csv';

describe('parseCsv', () => {
  it('strips a UTF-8 BOM and reads columns by name', () => {
    const t = parseCsv('\uFEFFDiv,Date,HomeTeam\nF1,09/08/19,Monaco\n');
    expect(t.header).toEqual(['Div', 'Date', 'HomeTeam']);
    expect(t.rows[0].values.get('Div')).toBe('F1');
    expect(t.rows[0].values.get('HomeTeam')).toBe('Monaco');
  });

  it('skips blank lines, including comma-only lines, and keeps line numbers', () => {
    const t = parseCsv('A,B\r\n\r\n1,2\r\n,,\r\n3,4\r\n');
    expect(t.rows.map((r) => [r.line, r.values.get('A')])).toEqual([
      [3, '1'],
      [5, '3'],
    ]);
  });

  it('accepts LF, CRLF and CR line endings', () => {
    for (const eol of ['\n', '\r\n', '\r']) {
      const t = parseCsv(`A,B${eol}1,2${eol}`);
      expect(t.rows).toHaveLength(1);
      expect(t.rows[0].values.get('B')).toBe('2');
    }
  });

  it('handles quoted fields, escaped quotes and embedded commas', () => {
    const t = parseCsv('A,B\n"x, y","say ""hi"""\n');
    expect(t.rows[0].values.get('A')).toBe('x, y');
    expect(t.rows[0].values.get('B')).toBe('say "hi"');
  });

  it('tolerates short rows and trailing empty header cells', () => {
    const t = parseCsv('A,B,C,,\n1,2\n');
    expect(t.header).toEqual(['A', 'B', 'C']);
    expect(t.rows[0].values.get('C')).toBe('');
  });

  it('counts non-empty cells beyond the header width', () => {
    const t = parseCsv('A,B\n1,2,,9\n');
    expect(t.rows[0].extraCells).toBe(1);
  });

  it('reports duplicated headers and keeps the first occurrence', () => {
    const t = parseCsv('A,B,A\n1,2,3\n');
    expect(t.duplicateHeaders).toEqual(['A']);
    expect(t.rows[0].values.get('A')).toBe('1');
  });

  it('reads a file without trailing newline', () => {
    expect(parseCsv('A\n1').rows[0].values.get('A')).toBe('1');
  });

  it('rejects an empty file and an unterminated quote', () => {
    expect(() => parseCsv('\uFEFF\n\n')).toThrow(CsvFormatError);
    expect(() => parseCsv('A\n"open\n')).toThrow(CsvFormatError);
  });
});
