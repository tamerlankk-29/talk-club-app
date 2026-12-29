import {
  parseAmount,
  parseBalance,
  parseDateTime,
  parseDuration,
  parseMembershipState,
  parseRecordStatus,
  parseValidity,
  visitsInName,
} from '../../src/modules/data-transfer/import-parsing';

const TZ = 'Asia/Almaty';
const iso = (value: string, time?: string) => parseDateTime(value, TZ, time)?.toFormat('yyyy-MM-dd HH:mm') ?? null;

describe('Reading Altegio exports', () => {
  it.each([
    ['04.01.2027 10:30', undefined, '2027-01-04 10:30'],
    ['04.01.2027', '18:30', '2027-01-04 18:30'],
    ['04.01.2027', '18:30 - 20:00', '2027-01-04 18:30'],
    ['2027-01-04 00:00', '1899-12-30 18:30', '2027-01-04 18:30'], // Excel date and time cells
    ['4 января 2027, 9:05', undefined, '2027-01-04 09:05'],
    ['10:30 04.01.2027', undefined, '2027-01-04 10:30'],
    ['04.01.27', undefined, '2027-01-04 00:00'],
    ['2027-01-04T05:30:00Z', undefined, '2027-01-04 10:30'],
    ['31.02.2027', undefined, null],
    ['tomorrow', undefined, null],
    ['', undefined, null],
  ])('date %s %s', (value, time, expected) => expect(iso(value, time)).toBe(expected));

  it.each([
    ['15 000,00 ₸', 15000],
    ['15,000.00', 15000],
    ['15.000,50', 15001],
    ['15 000', 15000],
    ['15,000', 15000],
    ['1500,5', 1501],
    ['26000 тг.', 26000],
    ['—', null],
  ])('amount %s', (value, expected) => expect(parseAmount(value)).toBe(expected));

  it('visits left', () => {
    expect(parseBalance('5')).toEqual({ remaining: 5, total: null });
    expect(parseBalance('5.00')).toEqual({ remaining: 5, total: null });
    expect(parseBalance('Осталось 5 из 8')).toEqual({ remaining: 5, total: 8 });
    expect(parseBalance('Speaking Club: 3')).toEqual({ remaining: 3, total: null });
    expect(parseBalance('0')).toEqual({ remaining: 0, total: null });
    expect(parseBalance('Speaking: 3, Individual: 2')).toBeNull();
    expect(parseBalance('-1')).toBeNull();
    expect(parseBalance('Безлимит')).toBeNull();
    expect(visitsInName('Стандарт 8 занятий')).toBe(8);
    expect(visitsInName('Стандарт')).toBeNull();
  });

  it('validity', () => {
    const from = parseDateTime('01.12.2026', TZ);
    const end = (v: string, f = from) => parseValidity(v, TZ, f)?.end.toFormat('yyyy-MM-dd HH:mm') ?? null;
    expect(end('до 05.01.2027')).toBe('2027-01-05 23:59');
    expect(end('01.12.2026 - 05.01.2027')).toBe('2027-01-05 23:59');
    expect(end('35 дней')).toBe('2027-01-05 23:59');
    expect(end('1 мес.')).toBe('2027-01-01 23:59');
    expect(end('35 дней', null)).toBeNull();
    expect(end('бессрочно')).toBeNull();
  });

  it('durations and statuses', () => {
    expect(['90', '90 мин', '1:30', '1 ч 30 мин', '1 ч', '5400', '', 'long'].map(parseDuration)).toEqual([90, 90, 90, 90, 60, 90, null, null]);
    expect(['Пришёл', 'Не пришел', 'Подтвердил', 'Не подтверждён', 'Ожидание клиента', 'Отменена', '1', '-1', '0', '2', ''].map((s) => parseRecordStatus(s))).toEqual([
      'ATTENDED', 'NO_SHOW', 'CONFIRMED', 'WAITING', 'WAITING', 'CANCELLED', 'ATTENDED', 'NO_SHOW', 'WAITING', 'CONFIRMED', 'UNKNOWN',
    ]);
    expect(parseRecordStatus('Подтвердил', 'Да')).toBe('CANCELLED');
    expect(parseRecordStatus('Подтвердил', 'Нет')).toBe('CONFIRMED');
    expect(['Активирован', 'Выпущен', 'Заморожен', 'Истёк', 'Возвращён', 'Не использован', 'Использован', ''].map(parseMembershipState)).toEqual([
      'ACTIVE', 'ACTIVE', 'FROZEN', 'INACTIVE', 'INACTIVE', 'ACTIVE', 'INACTIVE', 'ACTIVE',
    ]);
  });
});
