import { DateTime } from 'luxon';

/** Pure readers for values found in Altegio exports and spreadsheets. Unknown formats return null, never a guess. */

const DATE_PATTERNS: Array<[RegExp, string[]]> = [
  [/\d{4}-\d{2}-\d{2}/, ['yyyy-MM-dd']],
  [/\d{1,2}\.\d{1,2}\.\d{4}/, ['d.M.yyyy']],
  [/\d{1,2}\.\d{1,2}\.\d{2}(?!\d)/, ['d.M.yy']],
  [/\d{1,2}\/\d{1,2}\/\d{4}/, ['d/M/yyyy']],
  [/\d{1,2}\s+\p{L}{3,}\.?\s+\d{4}/u, ['d MMMM yyyy', 'd MMM yyyy']],
];

function readDate(text: string, tz: string): { date: DateTime; rest: string } | null {
  for (const [pattern, formats] of DATE_PATTERNS) {
    const match = pattern.exec(text);
    if (!match) continue;
    for (const format of formats) {
      for (const locale of ['ru', 'en']) {
        const date = DateTime.fromFormat(match[0].replace(/\s+/g, ' ').toLowerCase(), format, { zone: tz, locale });
        if (date.isValid) return { date, rest: text.slice(0, match.index) + ' ' + text.slice(match.index + match[0].length) };
      }
    }
  }
  return null;
}

/** "04.01.2022 10:30", "2026-12-30", "30 декабря 2026, 18:30"; a separate time column may be passed ("18:30 - 20:00" → 18:30). */
export function parseDateTime(value: string, tz: string, time = ''): DateTime | null {
  const text = value.trim();
  if (!text) return null;
  if (/T.*(Z|[+-]\d{2}:?\d{2})$/.test(text)) {
    const iso = DateTime.fromISO(text, { zone: tz });
    return iso.isValid ? iso : null;
  }
  const found = readDate(text, tz);
  if (!found) return null;
  // A date-only Excel cell reads as "… 00:00", so a separate time column wins over midnight.
  const own = /(\d{1,2}):(\d{2})/.exec(found.rest);
  const separate = /(\d{1,2}):(\d{2})/.exec(time);
  const clock = own && Number(own[1]) + Number(own[2]) > 0 ? own : (separate ?? own);
  if (!clock) return found.date;
  const dt = found.date.set({ hour: Number(clock[1]), minute: Number(clock[2]) });
  return Number(clock[1]) < 24 && Number(clock[2]) < 60 ? dt : null;
}

/** "15 000,00 ₸", "15,000.00", "15000" → 15000. */
export function parseAmount(value: string): number | null {
  let text = value.replace(/[^\d.,-]/g, '').replace(/[.,]+$/, '');
  if (!/\d/.test(text)) return null;
  const lastDot = text.lastIndexOf('.');
  const lastComma = text.lastIndexOf(',');
  if (lastDot >= 0 && lastComma >= 0) {
    const decimal = lastDot > lastComma ? '.' : ',';
    text = text.split(decimal === '.' ? ',' : '.').join('').replace(decimal, '.');
  } else if (lastDot >= 0 || lastComma >= 0) {
    // One kind of separator: groups of three digits are thousands, anything else is a decimal part.
    text = /^-?\d{1,3}([.,]\d{3})+$/.test(text) ? text.replace(/[.,]/g, '') : text.replace(',', '.');
  }
  const amount = Number(text);
  return Number.isFinite(amount) ? Math.round(amount) : null;
}

/** Remaining visits: "5", "5.00", "5 / 8", "Осталось 5 из 8". Several balances in one cell are ambiguous → null. */
export function parseBalance(value: string): { remaining: number; total: number | null } | null {
  const text = value.replace(/(\d)[.,]0+(?!\d)/g, '$1');
  const pair = /^\D*(\d+)\s*(?:\/|из|of)\s*(\d+)\D*$/i.exec(text);
  if (pair) return { remaining: Number(pair[1]), total: Number(pair[2]) };
  const single = /^[^\d-]*(\d+)\D*$/.exec(text);
  return single ? { remaining: Number(single[1]), total: null } : null;
}

/** Visits in a membership name: "Standard, 8 занятий" → 8. */
export function visitsInName(name: string): number | null {
  const match = /(\d+)\s*(?:занят|посещ|визит|урок|visit|session|class|сабақ|келу)/i.exec(name);
  return match ? Number(match[1]) : null;
}

/**
 * Validity of a membership: an end date ("до 05.01.2027"), a range ("01.12.2026 - 05.01.2027")
 * or a length ("35 дней", "1 мес.") counted from `from`.
 */
export function parseValidity(value: string, tz: string, from: DateTime | null): { start: DateTime | null; end: DateTime } | null {
  const first = readDate(value, tz);
  if (first) {
    const second = readDate(first.rest, tz);
    if (!second) return { start: null, end: first.date.endOf('day') };
    const [start, end] = first.date <= second.date ? [first.date, second.date] : [second.date, first.date];
    return { start, end: end.endOf('day') };
  }
  const length = /(\d+)\s*(дн|день|day|күн|мес|month|ай|нед|week|апта)/i.exec(value);
  if (!length || !from) return null;
  const n = Number(length[1]);
  const unit = length[2].toLowerCase();
  const duration = /^(мес|month|ай)/.test(unit) ? { months: n } : /^(нед|week|апта)/.test(unit) ? { weeks: n } : { days: n };
  return { start: null, end: from.plus(duration).endOf('day') };
}

/** "90", "90 мин", "1:30", "1 ч 30 мин", 5400 seconds → minutes. */
export function parseDuration(value: string): number | null {
  const text = value.trim().toLowerCase();
  const clock = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(text);
  if (clock) return Number(clock[1]) * 60 + Number(clock[2]) || null;
  const words = /^(?:(\d+)\s*(?:ч|h|сағ)\D*)?(?:(\d+)\s*(?:м|m)\D*)?$/.exec(text);
  if (words && (words[1] || words[2])) return Number(words[1] ?? 0) * 60 + Number(words[2] ?? 0) || null;
  const n = Number(text);
  if (!text || !Number.isInteger(n) || n <= 0) return null;
  return n >= 900 ? Math.round(n / 60) : n;
}

export type RecordStatus = 'ATTENDED' | 'NO_SHOW' | 'CANCELLED' | 'CONFIRMED' | 'WAITING' | 'UNKNOWN';

/** Altegio appointment status, by name (ru/en) or number (-1 no-show, 0 waiting, 1 arrived, 2 confirmed). */
export function parseRecordStatus(value: string, deleted = ''): RecordStatus {
  const text = value.trim().toLowerCase().replace(/ё/g, 'е');
  if (/^(да|yes|true|1|удален|deleted)/.test(deleted.trim().toLowerCase().replace(/ё/g, 'е'))) return 'CANCELLED';
  if (/(отмен|cancel|удален|deleted)/.test(text)) return 'CANCELLED';
  if (text === '-1' || /(не при|no.?show|absent|неявк|did not)/.test(text)) return 'NO_SHOW';
  if (text === '0' || /(ожида|не подтвер|pending|waiting|unconfirmed|not confirmed)/.test(text)) return 'WAITING';
  if (text === '2' || /(подтвер|confirm)/.test(text)) return 'CONFIRMED';
  if (text === '1' || /(приш|пришел|arrived|attended|came|show|оказан|заверш|complete)/.test(text)) return 'ATTENDED';
  return 'UNKNOWN';
}

export type MembershipState = 'ACTIVE' | 'FROZEN' | 'INACTIVE';

export function parseMembershipState(value: string): MembershipState {
  const text = value.trim().toLowerCase().replace(/ё/g, 'е');
  if (/(замороз|заморож|frozen|freeze|suspend)/.test(text)) return 'FROZEN';
  if (/(возвра|refund|удален|delet|аннулир|cancel|заблок|block|истек|expired|просроч|исполь?зован|завершен|used|closed|закрыт)/.test(text) && !/(не исполь|unused|not used)/.test(text)) return 'INACTIVE';
  return 'ACTIVE';
}
