import ExcelJS from 'exceljs';
import { parse } from 'csv-parse/sync';
import { DomainError } from '../../common/errors/domain-error';
import { CsvColumn, toCsv } from '../../common/utils/csv';
import { readXls } from './xls';

export type Row = Record<string, string>;

export interface Table {
  /** Column names as written in the file */
  columns: string[];
  /** Data rows with their line number in the file */
  rows: Array<{ line: number; data: Row }>;
}

const normalizeHeader = (h: string) => h.toLowerCase().replace(/ё/g, 'е').replace(/[\s_\-.,:;()«»"'№#₸]/g, '');

/** Text of a cell. Dates come out as "yyyy-MM-dd HH:mm": Excel stores the wall-clock time, which ExcelJS exposes as UTC. */
function cellText(cell: ExcelJS.Cell): string {
  const raw = cell.value;
  const value = raw && typeof raw === 'object' && 'result' in raw ? raw.result : raw;
  if (value instanceof Date) return value.toISOString().slice(0, 16).replace('T', ' ');
  return String(cell.text ?? '').trim();
}

/** UTF-8, UTF-16 or (older Windows exports) windows-1251. */
function decodeText(buffer: Buffer): string {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return new TextDecoder('utf-16le').decode(buffer);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder('windows-1251').decode(buffer);
  }
}

/** Exports often start with a title or a period, so the header is the early line that has the most known column names. */
function toTable(lines: Array<{ line: number; cells: string[] }>, known: Set<string>): Table {
  const filled = lines.filter((l) => l.cells.some(Boolean));
  if (!filled.length) return { columns: [], rows: [] };
  const score = (cells: string[]) => new Set(cells.map(normalizeHeader).filter((h) => known.has(h))).size;
  const header = filled.slice(0, 25).reduce((best, l) => (score(l.cells) > score(best.cells) ? l : best), filled[0]);
  const rows: Table['rows'] = [];
  for (const { line, cells } of filled) {
    if (line <= header.line || /^(итого|всего|total)/i.test(cells.find(Boolean) ?? '')) continue;
    const data: Row = {};
    header.cells.forEach((name, i) => {
      if (name && !data[name]) data[name] = cells[i] ?? '';
    });
    if (Object.values(data).some(Boolean)) rows.push({ line, data });
  }
  return { columns: [...new Set(header.cells.filter(Boolean))], rows };
}

/** Reads an uploaded CSV (comma, semicolon or tab), XLSX or XLS file. `knownColumns` helps to find the header line. */
export async function readTable(buffer: Buffer, fileName: string, knownColumns: string[]): Promise<Table> {
  const known = new Set(knownColumns.map(normalizeHeader));
  try {
    if (/\.xls$/i.test(fileName)) return toTable(readXls(buffer), known);
    if (/\.xlsx$/i.test(fileName)) {
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
      const sheet = workbook.worksheets.find((s) => s.actualRowCount > 0);
      if (!sheet) return { columns: [], rows: [] };
      const lines: Array<{ line: number; cells: string[] }> = [];
      sheet.eachRow((row, line) => {
        const cells: string[] = [];
        for (let col = 1; col <= sheet.columnCount; col += 1) cells.push(cellText(row.getCell(col)));
        lines.push({ line, cells });
      });
      return toTable(lines, known);
    }
    const text = decodeText(buffer).replace(/^\uFEFF/, '');
    const start = text.split(/\r?\n/).slice(0, 10).join('\n');
    const count = (d: string) => start.split(d).length;
    const delimiter = [',', ';', '\t'].reduce((best, d) => (count(d) > count(best) ? d : best));
    const records = parse(text, { trim: true, delimiter, relax_column_count: true, relax_quotes: true, skip_empty_lines: true, info: true }) as unknown as Array<{
      record: string[];
      info: { lines: number };
    }>;
    return toTable(records.map((r) => ({ line: r.info.lines, cells: r.record })), known);
  } catch {
    throw new DomainError('IMPORT_INVALID_FILE');
  }
}

/** Case/spacing-insensitive lookup of the first matching column among aliases. */
export function pick(row: Row, aliases: string[]): string {
  const normalized = new Map(Object.keys(row).map((k) => [normalizeHeader(k), k]));
  for (const alias of aliases) {
    const key = normalized.get(normalizeHeader(alias));
    if (key && row[key] !== undefined && row[key] !== '') return row[key];
  }
  return '';
}

/** Splits the file's columns into those the import reads and those it ignores. */
export function splitColumns(columns: string[], aliases: string[]): { recognized: string[]; ignored: string[] } {
  const known = new Set(aliases.map(normalizeHeader));
  return {
    recognized: columns.filter((c) => known.has(normalizeHeader(c))),
    ignored: columns.filter((c) => !known.has(normalizeHeader(c))),
  };
}

export function hasColumn(columns: string[], aliases: string[]): boolean {
  return splitColumns(columns, aliases).recognized.length > 0;
}

export async function toXlsx<T>(sheetName: string, rows: T[], columns: CsvColumn<T>[]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Talk Club';
  const sheet = workbook.addWorksheet(sheetName.slice(0, 31));
  sheet.columns = columns.map((c) => ({ header: c.header, key: c.header, width: Math.max(12, Math.min(40, c.header.length + 6)) }));
  for (const row of rows) {
    sheet.addRow(Object.fromEntries(columns.map((c) => [c.header, c.value(row) ?? ''])));
  }
  sheet.getRow(1).font = { bold: true };
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

export { toCsv };
export type { CsvColumn };
