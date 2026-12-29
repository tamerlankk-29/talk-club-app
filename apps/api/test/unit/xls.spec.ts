import { readFileSync } from 'fs';
import { join } from 'path';
import { readXls } from '../../src/modules/data-transfer/xls';

const fixture = (name: string) => readFileSync(join(__dirname, '../fixtures', name));

describe('readXls', () => {
  it('reads text split between records, dates and numbers from the first sheet with data', () => {
    const rows = readXls(fixture('long-strings.xls'));
    expect(rows).toHaveLength(121);
    expect(rows[0]).toEqual({ line: 1, cells: ['Text', 'Date', 'Number'] });
    for (let r = 1; r <= 120; r += 1) {
      const text = `Строка ${r} ${(r % 2 ? 'длинный текст ' : 'plain latin text ').repeat(9)}`.trim();
      expect(rows[r]).toEqual({ line: r + 1, cells: [text, '2026-12-30 18:30', String([r, r / 4, 77025550000 + r][r % 3])] });
    }
  });

  it('rejects anything that is not an old Excel file', () => {
    expect(() => readXls(Buffer.from('Имя;Телефон'))).toThrow();
    expect(() => readXls(fixture('long-strings.xls').subarray(0, 600))).toThrow();
  });
});
