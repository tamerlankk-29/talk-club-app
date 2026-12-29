/**
 * Reader for the old Excel format (.xls, BIFF8), the only one Altegio exports. Takes the values of
 * the first sheet that has any; formatting, charts and macros are ignored.
 */

const FREE = 0xfffffffa; // this value and above mark the end of a chain or an unused sector

/** The "Workbook" stream of the compound file. */
function workbookStream(file: Buffer): Buffer {
  if (file.length < 512 || file.readUInt32BE(0) !== 0xd0cf11e0) throw new Error('Not an .xls file');
  const size = 1 << file.readUInt16LE(30);
  const miniSize = 1 << file.readUInt16LE(32);
  const sector = (id: number) => file.subarray((id + 1) * size, (id + 2) * size);
  const perSector = size / 4;

  const fatIds: number[] = [];
  for (let i = 0; i < 109; i += 1) fatIds.push(file.readUInt32LE(76 + i * 4));
  let next = file.readUInt32LE(68);
  for (let guard = file.readUInt32LE(72); guard > 0 && next < FREE; guard -= 1) {
    const s = sector(next);
    for (let i = 0; i < perSector - 1; i += 1) fatIds.push(s.readUInt32LE(i * 4));
    next = s.readUInt32LE((perSector - 1) * 4);
  }
  const table = (ids: number[]) => ids.flatMap((id) => Array.from({ length: perSector }, (_, i) => sector(id).readUInt32LE(i * 4)));
  const fat = table(fatIds.filter((id) => id < FREE));
  const chain = (first: number, links: number[]) => {
    const ids: number[] = [];
    for (let id = first; id < FREE && id !== undefined && ids.length <= links.length; id = links[id]) ids.push(id);
    return ids;
  };
  const read = (first: number) => Buffer.concat(chain(first, fat).map(sector));

  const directory = read(file.readUInt32LE(48));
  const entries = Array.from({ length: Math.floor(directory.length / 128) }, (_, i) => directory.subarray(i * 128, (i + 1) * 128)).map((e) => ({
    name: e.toString('utf16le', 0, Math.max(0, e.readUInt16LE(64) - 2)),
    type: e[66],
    first: e.readUInt32LE(116),
    size: e.readUInt32LE(120),
  }));
  const book = entries.find((e) => e.type === 2 && e.name === 'Workbook');
  const root = entries.find((e) => e.type === 5);
  if (!book) throw new Error('No BIFF8 workbook');
  if (book.size >= file.readUInt32LE(56) || !root) return read(book.first).subarray(0, book.size);
  // Small files keep their data in the "mini stream" of the root entry.
  const mini = read(root.first);
  const miniFat = table(chain(file.readUInt32LE(60), fat));
  return Buffer.concat(chain(book.first, miniFat).map((id) => mini.subarray(id * miniSize, (id + 1) * miniSize))).subarray(0, book.size);
}

interface BiffRecord {
  type: number;
  /** The record and its CONTINUE parts */
  parts: Buffer[];
}

function records(stream: Buffer, from: number): BiffRecord[] {
  const out: BiffRecord[] = [];
  for (let pos = from; pos + 4 <= stream.length; ) {
    const type = stream.readUInt16LE(pos);
    const data = stream.subarray(pos + 4, pos + 4 + stream.readUInt16LE(pos + 2));
    pos += 4 + data.length;
    if (type === 0x3c && out.length) out[out.length - 1].parts.push(data);
    else out.push({ type, parts: [data] });
    if (type === 0x0a) break;
  }
  return out;
}

/** Reads strings that may be split between a record and its continuations. */
class StringReader {
  private part = 0;
  constructor(
    private readonly parts: Buffer[],
    private pos: number,
  ) {}

  private settle(): void {
    while (this.pos >= this.parts[this.part].length && this.part < this.parts.length - 1) {
      this.pos -= this.parts[this.part].length;
      this.part += 1;
    }
  }
  private byte(): number {
    this.settle();
    return this.parts[this.part].readUInt8(this.pos++);
  }
  private number(bytes: number): number {
    let n = 0;
    for (let i = 0; i < bytes; i += 1) n += this.byte() * 256 ** i;
    return n;
  }

  text(): string {
    const length = this.number(2);
    const flags = this.byte();
    const runs = flags & 8 ? this.number(2) : 0;
    const extra = flags & 4 ? this.number(4) : 0;
    let wide = (flags & 1) === 1;
    let out = '';
    for (let left = length; left > 0; ) {
      if (this.pos >= this.parts[this.part].length) {
        // Characters that go on in the next part start with their own width flag.
        this.settle();
        wide = (this.byte() & 1) === 1;
      }
      const here = this.parts[this.part];
      const width = wide ? 2 : 1;
      const count = Math.min(left, Math.floor((here.length - this.pos) / width));
      if (count <= 0) throw new Error('Broken string');
      out += here.toString(wide ? 'utf16le' : 'latin1', this.pos, this.pos + count * width);
      this.pos += count * width;
      left -= count;
    }
    this.pos += runs * 4 + extra;
    return out;
  }
}

function rk(value: number): number {
  let n: number;
  if (value & 2) n = value >> 2;
  else {
    const b = Buffer.alloc(8);
    b.writeUInt32LE((value & 0xfffffffc) >>> 0, 4);
    n = b.readDoubleLE(0);
  }
  return value & 1 ? n / 100 : n;
}

/** Rows of the first sheet with data. Dates come out as "yyyy-MM-dd HH:mm", like in .xlsx files. */
export function readXls(file: Buffer): Array<{ line: number; cells: string[] }> {
  const stream = workbookStream(file);
  if (stream.readUInt16LE(4) !== 0x0600) throw new Error('Only Excel 97–2003 files are supported');
  const strings: string[] = [];
  const sheets: number[] = [];
  const formats = new Map<number, string>();
  const cellFormats: number[] = [];
  let epoch = Date.UTC(1899, 11, 30);
  for (const { type, parts } of records(stream, 0)) {
    const d = parts[0];
    if (type === 0x2f) throw new Error('The file is protected with a password');
    else if (type === 0x85 && d[5] === 0) sheets.push(d.readUInt32LE(0));
    else if (type === 0x22 && d.readUInt16LE(0) === 1) epoch = Date.UTC(1904, 0, 1);
    else if (type === 0x41e) formats.set(d.readUInt16LE(0), new StringReader(parts, 2).text());
    else if (type === 0xe0) cellFormats.push(d.readUInt16LE(2));
    else if (type === 0xfc) {
      const reader = new StringReader(parts, 8);
      for (let i = d.readUInt32LE(4); i > 0; i -= 1) strings.push(reader.text());
    }
  }
  const isDate = (xf: number) => {
    const id = cellFormats[xf] ?? 0;
    if ((id >= 14 && id <= 22) || (id >= 45 && id <= 47)) return true;
    return /[dyhs]/i.test((formats.get(id) ?? '').replace(/"[^"]*"|\[[^\]]*\]|\\./g, '').replace(/general/gi, ''));
  };
  const numberText = (n: number, xf: number) =>
    isDate(xf) ? new Date(Math.round((epoch + n * 86_400_000) / 60_000) * 60_000).toISOString().slice(0, 16).replace('T', ' ') : String(Number(n.toPrecision(15)));

  for (const start of sheets) {
    const rows = new Map<number, string[]>();
    const set = (row: number, col: number, text: string) => {
      const cells = rows.get(row) ?? [];
      cells[col] = text.trim();
      rows.set(row, cells);
    };
    let formula: [number, number] | null = null;
    for (const { type, parts } of records(stream, start)) {
      const d = parts[0];
      if (type === 0x207 && formula) set(...formula, new StringReader(parts, 0).text());
      if (type === 0x207 || d.length < 6) continue;
      const row = d.readUInt16LE(0);
      const col = d.readUInt16LE(2);
      const xf = d.readUInt16LE(4);
      if (type === 0xfd) set(row, col, strings[d.readUInt32LE(6)] ?? '');
      else if (type === 0x204 || type === 0xd6) set(row, col, new StringReader(parts, 6).text());
      else if (type === 0x203) set(row, col, numberText(d.readDoubleLE(6), xf));
      else if (type === 0x27e) set(row, col, numberText(rk(d.readInt32LE(6)), xf));
      else if (type === 0xbd) for (let i = 0; 4 + i * 6 + 6 <= d.length - 2; i += 1) set(row, col + i, numberText(rk(d.readInt32LE(6 + i * 6)), d.readUInt16LE(4 + i * 6)));
      else if (type === 0x06) {
        // A formula that gives text has 0xFFFF here, and the text follows in its own record.
        const special = d.readUInt16LE(12) === 0xffff;
        formula = special && d[6] === 0 ? [row, col] : null;
        if (!special) set(row, col, numberText(d.readDoubleLE(6), xf));
      }
    }
    if (rows.size) {
      return [...rows]
        .sort(([a], [b]) => a - b)
        .map(([row, cells]) => ({ line: row + 1, cells: Array.from(cells, (c) => c ?? '') }));
    }
  }
  return [];
}
