import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { Client, ClientCategory, MembershipPlan, Prisma, Teacher } from '@prisma/client';
import { DateTime } from 'luxon';
import type { AuthUser } from '../../common/auth/auth-user';
import { ClockService } from '../../common/clock/clock.service';
import { DomainError } from '../../common/errors/domain-error';
import { requestLocale } from '../../common/request-context';
import { fullName } from '../../common/utils/names';
import { normalizePhone } from '../../common/utils/phone';
import { computeMembershipExpiry, hasStarted, NOT_STARTED_EXPIRY } from '../../domain/membership-rules';
import { formatSessionTime, localClock, localDate } from '../../common/utils/time';
import { lockRows, PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { CatalogService } from '../catalog/catalog.service';
import { PipelineService, STAGE_LABELS } from '../crm/pipeline.service';
import { MembershipLedgerService } from '../memberships/membership-ledger.service';
import { type ImportedValidity, MembershipsService } from '../memberships/memberships.service';
import { ReportsService } from '../reports/reports.service';
import { SettingsService } from '../settings/settings.service';
import {
  parseAmount,
  parseBalance,
  parseDateTime,
  parseDuration,
  parseMembershipState,
  parseRecordStatus,
  parseValidity,
  visitsInName,
} from './import-parsing';
import { IMPORT_TEXTS, ImportTexts } from './import-texts';
import { CsvColumn, hasColumn, pick, readTable, Row, splitColumns, Table, toCsv, toXlsx } from './tabular';

export const EXPORT_DATASETS = ['clients', 'attendance', 'payments', 'memberships', 'bookings', 'leads', 'revenue'] as const;
export type ExportDataset = (typeof EXPORT_DATASETS)[number];
export type ImportKind = 'clients' | 'altegio-clients' | 'altegio-memberships' | 'altegio-visits' | 'altegio-payments';

export interface ImportResult {
  jobId: string;
  dryRun: boolean;
  total: number;
  created: number;
  updated: number;
  skipped: number;
  errors: Array<{ row: number; message: string }>;
  notes: string[];
  columns: { recognized: string[]; ignored: string[] };
}

type Outcome = 'created' | 'updated' | 'skipped';

/** A row that cannot be imported, with a reason for the person importing. */
class RowError extends Error {}

/** Everything one import run keeps between rows. */
interface ImportRun {
  tz: string;
  dryRun: boolean;
  actorId: string;
  now: Date;
  t: ImportTexts;
  /** Totals shown under the result */
  counts: { inactive: number; firstVisitExpiry: number; notStarted: number; sharedExpiry: number; futureWithVisit: number; futureFree: number; pastUnmarked: number };
  /** One-off remarks (new teacher, matched plan) */
  remarks: Set<string>;
  /** Last day of memberships without an expiry date in the file */
  validUntil: DateTime | null;
  /** …or their length in days from the first visit */
  validDays: number | null;
  /** Usual number of visits by membership type */
  visitsByType: Map<string, number>;
  newSessions: Set<string>;
  /** Start times in the file by teacher name as written. */
  starts: Map<string, Set<number>>;
  /** How often a membership number was met in this file */
  refs: Map<string, number>;
  /** Visits a preview would take from each membership */
  previewVisits: Map<string, number>;
  teachers: Teacher[];
  plans: MembershipPlan[];
}

const IMPORT_REASON = 'Imported from Altegio';
const MIN_UPCOMING_MINUTES = 30;
const LOOKS_LIKE_PHONE = /^\+?[\d\s()-]{10,}$/;
const NOT_CUSTOMER_YET = ['NEW_LEAD', 'CONTACTED', 'INTERESTED', 'TRIAL_BOOKED', 'TRIAL_ATTENDED'];

/** Where the number of write-offs goes when the file lists them one by one. */
const WRITE_OFFS = 'Списано';
/** Date of the earliest write-off, added by `groupWriteOffs` too */
const FIRST_WRITE_OFF = 'Первое списание';

const A = {
  firstName: ['first_name', 'firstname', 'Имя', 'First name', 'name', 'Name', 'Клиент', 'Client', 'ФИО', 'Full name', 'Имя клиента', 'Client name', 'Владелец', 'Покупатель', 'Owner', 'Buyer'],
  lastName: ['last_name', 'lastname', 'Фамилия', 'Last name', 'Surname'],
  phone: ['phone', 'Телефон', 'Сотовый', 'Phone number', 'Номер телефона', 'Мобильный', 'mobile', 'client phone', 'Телефон клиента', 'Телефон владельца', 'Телефон покупателя', 'Owner phone', 'Buyer phone'],
  email: ['email', 'E-mail', 'Почта', 'Email address'],
  birthDate: ['birth_date', 'birthday', 'Дата рождения', 'Birth date', 'День рождения'],
  notes: ['notes', 'comment', 'Комментарий', 'Примечание', 'Comments'],
  level: ['level', 'Уровень', 'English level'],
  category: ['category', 'Категория клиента', 'client type', 'type'],
  source: ['source', 'Источник', 'Lead source'],
  tags: ['tags', 'Категории', 'Метки', 'labels', 'Теги'],
  lastVisit: ['last_visit', 'Последний визит', 'Last visit', 'Дата последнего визита'],
  visits: ['visits', 'Визиты', 'Кол-во визитов', 'Visit count', 'Количество визитов', 'Количество посещений'],
  spent: ['spent', 'Потрачено', 'Сумма', 'Total spent', 'Оплачено', 'Потратил', 'Оплатил'],
  marketing: ['marketing_consent', 'Согласие на рассылку', 'Согласен на получение рассылок', 'marketing'],
  date: ['date', 'Дата', 'Дата визита', 'Visit date', 'Дата и время', 'Дата записи', 'Дата сеанса', 'Date and time', 'Appointment date', 'Дата оплаты', 'Payment date'],
  time: ['time', 'Время', 'Start time', 'Время начала', 'Время визита', 'Время записи', 'Начало'],
  deleted: ['Удалена', 'Удалён', 'Удалено', 'Запись удалена', 'deleted'],
  staff: ['staff', 'teacher', 'Сотрудник', 'Мастер', 'Преподаватель', 'Specialist', 'Специалист', 'Team member'],
  service: ['service', 'Услуга', 'Услуги', 'Session'],
  status: ['status', 'Статус', 'Статус визита', 'Статус записи', 'Visit status', 'Attendance', 'Посещение'],
  duration: ['duration', 'Длительность', 'Duration (min)'],
  amount: ['amount', 'Сумма', 'Sum', 'Paid', 'Оплата'],
  method: ['method', 'Способ оплаты', 'Payment method', 'Тип оплаты'],
  description: ['description', 'Назначение', 'Товар', 'Product', 'Абонемент'],
  membershipNumber: ['Номер абонемента', '№ абонемента', 'Код абонемента', 'Membership number', 'Membership code', 'Номер', '№', 'Код', 'number', 'code'],
  membershipName: ['Тип абонемента', 'Название абонемента', 'Вид абонемента', 'Абонемент', 'Membership type', 'Membership', 'Тип', 'Название', 'type', 'title'],
  balance: ['Остаток', 'Баланс', 'Текущий остаток по абонементу', 'Текущий остаток', 'Остаток посещений', 'Остаток визитов', 'Остаток занятий', 'Остаток услуг', 'Осталось', 'Осталось посещений', 'Осталось визитов', 'Осталось занятий', 'Текущий баланс', 'Balance', 'Current balance', 'Remaining', 'Visits left', 'Visits remaining'],
  visitsTotal: ['Всего посещений', 'Количество посещений', 'Количество занятий', 'Посещений', 'Номинал', 'Total visits', 'Visits total'],
  visitsUsed: ['Использовано', 'Использовано посещений', WRITE_OFFS, 'Used', 'Visits used'],
  writtenOffAt: ['Дата списания', 'Write-off date'],
  validity: ['Действует до', 'Срок действия', 'Срок действия до', 'Действителен до', 'Годен до', 'Дата окончания', 'Дата окончания действия', 'Окончание', 'Истекает', 'Valid until', 'Valid till', 'Validity', 'Validity period', 'Expires', 'Expiration date', 'Expiry date', 'End date'],
  activatedAt: ['Дата активации', 'Активирован', 'Дата начала', 'Дата начала действия', 'Activation date', 'Activated', 'Start date'],
  soldAt: ['Дата продажи', 'Дата покупки', 'Продан', 'Дата и время продажи', 'Sale date', 'Date of sale', 'Sold', 'Purchase date', 'Дата'],
  cost: ['Стоимость', 'Цена', 'Стоимость абонемента', 'Cost', 'Price', 'Сумма'],
};

const CLIENT_COLUMNS = [A.firstName, A.lastName, A.phone, A.email, A.birthDate, A.notes, A.level, A.category, A.source, A.tags, A.lastVisit, A.marketing];

/** Columns each import reads, and those it cannot work without. */
const COLUMNS: Record<ImportKind, { reads: string[][]; needs: Array<[keyof ImportTexts['column'], string[][]]> }> = {
  clients: { reads: CLIENT_COLUMNS, needs: [['name', [A.firstName]], ['phone', [A.phone, A.email]]] },
  'altegio-clients': { reads: [...CLIENT_COLUMNS, A.visits, A.spent], needs: [['name', [A.firstName]], ['phone', [A.phone, A.email]]] },
  'altegio-memberships': {
    reads: [A.firstName, A.phone, A.membershipNumber, A.membershipName, A.balance, A.visitsTotal, A.visitsUsed, A.writtenOffAt, A.validity, A.activatedAt, A.soldAt, A.cost, A.status],
    // The Altegio report has the phone number in the column "Клиент".
    needs: [['phone', [A.phone, A.firstName]], ['balance', [A.balance, A.visitsUsed]], ['expiry', [A.validity]]],
  },
  'altegio-visits': {
    reads: [A.firstName, A.phone, A.date, A.time, A.staff, A.service, A.status, A.duration, A.deleted],
    needs: [['phone', [A.phone]], ['date', [A.date]]],
  },
  'altegio-payments': { reads: [A.phone, A.amount, A.date, A.method, A.description], needs: [['phone', [A.phone]], ['amount', [A.amount]], ['date', [A.date]]] },
};

const words = (text: string) => text.toLowerCase().replace(/ё/g, 'е').split(/[^\p{L}\p{N}]+/u).filter(Boolean);

function mapCategory(value: string): ClientCategory | undefined {
  const v = value.trim().toLowerCase();
  if (!v) return undefined;
  if (/(teen|подрост)/.test(v)) return 'TEEN';
  if (/(child|kid|дет|ребен)/.test(v)) return 'CHILD';
  if (/(business|бизнес)/.test(v)) return 'BUSINESS';
  if (/(individual|индивид)/.test(v)) return 'INDIVIDUAL';
  return 'ADULT';
}

/** CSV/XLSX exports and imports (client lists, Altegio migration). */
@Injectable()
export class DataTransferService {
  private readonly logger = new Logger(DataTransferService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly reports: ReportsService,
    private readonly catalog: CatalogService,
    private readonly pipeline: PipelineService,
    private readonly memberships: MembershipsService,
    private readonly ledger: MembershipLedgerService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
  ) {}

  // ═════════════════ Exports ═════════════════

  async export(dataset: ExportDataset, format: 'csv' | 'xlsx', from: string | undefined, to: string | undefined, actor: AuthUser) {
    const range = await this.reports.range(from, to, 365);
    const tz = range.tz;
    const d = (date: Date | null | undefined) => (date ? localDate(date, tz) : '');
    const dt = (date: Date | null | undefined) => (date ? `${localDate(date, tz)} ${localClock(date, tz)}` : '');
    const expires = (m?: { expiresAt: Date }) => (m && hasStarted(m) ? d(m.expiresAt) : '');
    let rows: unknown[] = [];
    let columns: CsvColumn<any>[] = [];

    switch (dataset) {
      case 'clients': {
        const now = this.clock.now();
        rows = await this.prisma.client.findMany({
          where: { status: { not: 'ANONYMIZED' } },
          include: {
            level: true,
            source: true,
            tags: { include: { tag: true } },
            memberships: { where: { status: 'ACTIVE', expiresAt: { gt: now } }, orderBy: { expiresAt: 'asc' }, take: 1 },
            _count: { select: { bookings: { where: { status: 'ATTENDED' } } } },
          },
          orderBy: { createdAt: 'asc' },
        });
        columns = [
          { header: 'First name', value: (c) => c.firstName },
          { header: 'Last name', value: (c) => c.lastName },
          { header: 'Phone', value: (c) => c.phone },
          { header: 'Email', value: (c) => c.email },
          { header: 'Category', value: (c) => c.category },
          { header: 'Level', value: (c) => c.level?.name },
          { header: 'Source', value: (c) => c.source?.name },
          { header: 'Status', value: (c) => c.status },
          { header: 'Registered', value: (c) => d(c.createdAt) },
          { header: 'Last visit', value: (c) => d(c.lastVisitAt) },
          { header: 'Membership', value: (c) => c.memberships[0]?.planName },
          { header: 'Visits remaining', value: (c) => c.memberships[0]?.visitsRemaining },
          { header: 'Membership expires', value: (c) => expires(c.memberships[0]) },
          { header: 'Total visits', value: (c) => c._count.bookings },
          { header: 'Marketing consent', value: (c) => (c.marketingConsent ? 'yes' : 'no') },
          { header: 'Tags', value: (c) => c.tags.map((t: { tag: { name: string } }) => t.tag.name).join(', ') },
        ];
        break;
      }
      case 'attendance':
      case 'bookings': {
        rows = await this.prisma.booking.findMany({
          where: {
            session: { startsAt: { gte: range.from, lte: range.to } },
            ...(dataset === 'attendance' ? { status: { in: ['ATTENDED', 'NO_SHOW'] } } : {}),
          },
          include: {
            client: { select: { firstName: true, lastName: true, phone: true } },
            attendance: true,
            membership: { select: { planName: true } },
            session: { include: { teacher: { select: { firstName: true, lastName: true } }, groupType: { select: { name: true } }, room: { select: { name: true } } } },
          },
          orderBy: { session: { startsAt: 'asc' } },
        });
        columns = [
          { header: 'Date', value: (b) => d(b.session.startsAt) },
          { header: 'Time', value: (b) => localClock(b.session.startsAt, tz) },
          { header: 'Session', value: (b) => b.session.title ?? b.session.groupType?.name ?? 'Speaking Club' },
          { header: 'Teacher', value: (b) => (b.session.teacher ? fullName(b.session.teacher.firstName, b.session.teacher.lastName) : '') },
          { header: 'Room', value: (b) => b.session.room?.name },
          { header: 'Client', value: (b) => fullName(b.client.firstName, b.client.lastName) },
          { header: 'Phone', value: (b) => b.client.phone },
          { header: 'Booking type', value: (b) => b.kind },
          { header: 'Status', value: (b) => b.status },
          { header: 'Attendance', value: (b) => b.attendance?.status },
          { header: 'Marked by', value: (b) => b.attendance?.method },
          { header: 'Membership', value: (b) => b.membership?.planName },
          { header: 'Booked at', value: (b) => dt(b.bookedAt) },
          { header: 'Cancelled at', value: (b) => dt(b.cancelledAt) },
          { header: 'Visit returned', value: (b) => (b.visitReturned ? 'yes' : 'no') },
        ];
        break;
      }
      case 'payments': {
        rows = await this.prisma.payment.findMany({
          where: { createdAt: { gte: range.from, lte: range.to } },
          include: { client: { select: { firstName: true, lastName: true, phone: true } }, method: true, confirmedBy: { select: { displayName: true } } },
          orderBy: { createdAt: 'asc' },
        });
        columns = [
          { header: 'Created', value: (p) => dt(p.createdAt) },
          { header: 'Paid', value: (p) => dt(p.paidAt) },
          { header: 'Client', value: (p) => fullName(p.client.firstName, p.client.lastName) },
          { header: 'Phone', value: (p) => p.client.phone },
          { header: 'Product', value: (p) => p.productType },
          { header: 'Description', value: (p) => p.description },
          { header: 'Amount (KZT)', value: (p) => p.amount },
          { header: 'Refunded (KZT)', value: (p) => p.refundedAmount },
          { header: 'Status', value: (p) => p.status },
          { header: 'Method', value: (p) => p.method.name },
          { header: 'Reference', value: (p) => p.reference },
          { header: 'Confirmed by', value: (p) => p.confirmedBy?.displayName },
        ];
        break;
      }
      case 'memberships': {
        rows = await this.prisma.membership.findMany({
          where: { createdAt: { gte: range.from, lte: range.to } },
          include: { client: { select: { firstName: true, lastName: true, phone: true } } },
          orderBy: { createdAt: 'asc' },
        });
        columns = [
          { header: 'Client', value: (m) => fullName(m.client.firstName, m.client.lastName) },
          { header: 'Phone', value: (m) => m.client.phone },
          { header: 'Plan', value: (m) => m.planName },
          { header: 'Status', value: (m) => m.status },
          { header: 'Visits', value: (m) => m.visitsTotal },
          { header: 'Visits remaining', value: (m) => m.visitsRemaining },
          { header: 'Start', value: (m) => d(m.startsAt) },
          { header: 'Expires', value: (m) => expires(m) },
          { header: 'Price (KZT)', value: (m) => m.price },
          { header: 'Renewal', value: (m) => (m.isRenewal ? 'yes' : 'no') },
        ];
        break;
      }
      case 'leads': {
        rows = await this.prisma.lead.findMany({
          include: { source: true, assignedTo: { select: { displayName: true } } },
          orderBy: { createdAt: 'asc' },
        });
        columns = [
          { header: 'Name', value: (l) => l.name },
          { header: 'Phone', value: (l) => l.phone },
          { header: 'Email', value: (l) => l.email },
          { header: 'Stage', value: (l) => STAGE_LABELS[l.stage as keyof typeof STAGE_LABELS] },
          { header: 'Source', value: (l) => l.source?.name },
          { header: 'Assigned to', value: (l) => l.assignedTo?.displayName },
          { header: 'Created', value: (l) => d(l.createdAt) },
          { header: 'Stage changed', value: (l) => d(l.stageChangedAt) },
          { header: 'Notes', value: (l) => l.notes },
        ];
        break;
      }
      case 'revenue': {
        const report = await this.reports.revenue(range, 'day');
        rows = report.series;
        columns = [
          { header: 'Date', value: (r) => r.period },
          { header: 'Payments', value: (r) => r.count },
          { header: 'Revenue (KZT)', value: (r) => r.revenue },
          { header: 'Refunds (KZT)', value: (r) => r.refunds },
          { header: 'Net (KZT)', value: (r) => r.net },
        ];
        break;
      }
    }
    await this.audit.log({ actor, action: 'data.export', entityType: 'Export', entityId: dataset, newValue: { format, from, to, rows: rows.length } });
    const stamp = DateTime.fromJSDate(this.clock.now(), { zone: tz }).toFormat('yyyyMMdd-HHmm');
    if (format === 'xlsx') {
      return { filename: `talk-club-${dataset}-${stamp}.xlsx`, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: await toXlsx(dataset, rows, columns) };
    }
    return { filename: `talk-club-${dataset}-${stamp}.csv`, contentType: 'text/csv; charset=utf-8', body: Buffer.from(toCsv(rows, columns), 'utf8') };
  }

  // ═════════════════ Imports ═════════════════

  /**
   * For memberships whose expiry date is not in the file: `validDays` counts it from the first visit, and
   * `validUntil` (yyyy-MM-dd) is for those already over by that rule, or for all without `validDays`.
   */
  async import(
    kind: ImportKind,
    file: { buffer: Buffer; originalname: string },
    dryRun: boolean,
    actor: AuthUser,
    { validUntil, validDays }: { validUntil?: string; validDays?: number } = {},
  ): Promise<ImportResult> {
    const t = IMPORT_TEXTS[requestLocale()];
    const spec = COLUMNS[kind];
    const reads = spec.reads.flat();
    const table = await readTable(file.buffer, file.originalname, reads);
    const tz = await this.catalog.defaultTimezone();
    const rows = kind === 'altegio-memberships' ? this.groupWriteOffs(table.rows, tz) : table.rows;
    if (!rows.length) throw new DomainError('IMPORT_INVALID_FILE', { message: 'The file has no data rows.' });
    if (rows.length > 20_000) throw new DomainError('IMPORT_INVALID_FILE', { message: 'Please split files larger than 20,000 rows.' });
    const lastDay = validUntil ? DateTime.fromISO(validUntil, { zone: tz }).endOf('day') : null;
    if (lastDay && lastDay.toJSDate() <= this.clock.now()) throw new DomainError('IMPORT_INVALID_FILE', { message: t.validUntilPast });
    const missing = spec.needs.filter(([name, options]) => !(name === 'expiry' && (lastDay || validDays)) && !hasColumn(table.columns, options.flat())).map(([name]) => t.column[name]);
    if (missing.length === 1 && missing[0] === t.column.expiry) throw new DomainError('IMPORT_INVALID_FILE', { message: t.expiryNeeded });
    if (missing.length) {
      throw new DomainError('IMPORT_INVALID_FILE', { message: t.missingColumns(missing.join(', '), table.columns.slice(0, 40).join(', ')) });
    }
    const job = await this.prisma.importJob.create({
      data: { source: kind, fileName: file.originalname, dryRun, totalRows: rows.length, createdById: actor.id },
    });
    const run: ImportRun = {
      tz,
      validUntil: lastDay,
      validDays: validDays ?? null,
      visitsByType: kind === 'altegio-memberships' ? this.usualVisits(rows.map((r) => r.data)) : new Map(),
      dryRun,
      actorId: actor.id,
      now: this.clock.now(),
      t,
      counts: { inactive: 0, firstVisitExpiry: 0, notStarted: 0, sharedExpiry: 0, futureWithVisit: 0, futureFree: 0, pastUnmarked: 0 },
      remarks: new Set(),
      newSessions: new Set(),
      starts: new Map(),
      refs: new Map(),
      previewVisits: new Map(),
      teachers: kind === 'altegio-visits' ? await this.prisma.teacher.findMany() : [],
      plans: kind === 'altegio-memberships' ? await this.prisma.membershipPlan.findMany({ orderBy: { sortOrder: 'asc' } }) : [],
    };
    if (kind === 'altegio-visits') this.collectStarts(rows.map((r) => r.data), run);
    const result: ImportResult = {
      jobId: job.id,
      dryRun,
      total: rows.length,
      created: 0,
      updated: 0,
      skipped: 0,
      errors: [],
      notes: [],
      columns: splitColumns(table.columns, reads),
    };
    let rejected = 0;
    for (const { line, data } of rows) {
      try {
        result[await this.importRow(kind, data, run)] += 1;
      } catch (error) {
        result.skipped += 1;
        rejected += 1;
        if (!(error instanceof RowError)) this.logger.warn(`Import ${job.id}, line ${line}: ${(error as Error).name} ${(error as { code?: string }).code ?? ''}`);
        if (result.errors.length < 200) result.errors.push({ row: line, message: error instanceof RowError ? error.message : t.dbError });
      }
    }
    const { counts } = run;
    result.notes = [
      ...run.remarks,
      ...(counts.firstVisitExpiry && validDays ? [t.firstVisitExpiry(counts.firstVisitExpiry, validDays)] : []),
      ...(counts.notStarted && validDays ? [t.notStarted(counts.notStarted, validDays)] : []),
      ...(counts.sharedExpiry && lastDay ? [(validDays ? t.lateExpiry : t.sharedExpiry)(counts.sharedExpiry, lastDay.toFormat('dd.MM.yyyy'))] : []),
      ...(counts.inactive ? [t.inactiveMemberships(counts.inactive)] : []),
      ...(counts.futureWithVisit ? [t.futureWithVisit(counts.futureWithVisit)] : []),
      ...(counts.futureFree ? [t.futureWithoutMembership(counts.futureFree)] : []),
      ...(run.newSessions.size ? [t.sessionsCreated(run.newSessions.size)] : []),
      ...(counts.pastUnmarked ? [t.pastUnmarked(counts.pastUnmarked)] : []),
    ];
    await this.prisma.importJob.update({
      where: { id: job.id },
      data: {
        status: 'COMPLETED',
        createdCount: result.created,
        updatedCount: result.updated,
        skippedCount: result.skipped,
        errors: result.errors as unknown as Prisma.InputJsonValue,
        finishedAt: this.clock.now(),
      },
    });
    await this.audit.log({ actor, action: 'data.import', entityType: 'ImportJob', entityId: job.id, newValue: { kind, dryRun, total: result.total, created: result.created, updated: result.updated, skipped: result.skipped, errors: rejected } });
    return result;
  }

  private importRow(kind: ImportKind, row: Row, run: ImportRun): Promise<Outcome> {
    switch (kind) {
      case 'altegio-memberships':
        return this.importMembership(row, run);
      case 'altegio-visits':
        return this.importVisit(row, run);
      case 'altegio-payments':
        return this.importPayment(row, run);
      default:
        return this.importClient(row, run, kind === 'altegio-clients');
    }
  }

  async jobs() {
    return this.prisma.importJob.findMany({ orderBy: { createdAt: 'desc' }, take: 50 });
  }

  /** Matches by phone, then email — never creates a duplicate client. Existing data is only filled in, not overwritten. */
  private async importClient(row: Row, run: ImportRun, altegio: boolean): Promise<Outcome> {
    const { tz, dryRun, t } = run;
    let firstName = pick(row, A.firstName);
    let lastName = pick(row, A.lastName);
    if (firstName && !lastName && firstName.includes(' ')) {
      const [first, ...rest] = firstName.split(/\s+/);
      firstName = first;
      lastName = rest.join(' ');
    }
    const rawPhone = pick(row, A.phone);
    const phone = rawPhone ? this.readPhone(rawPhone) : null;
    const email = pick(row, A.email).toLowerCase() || null;
    if (!firstName) throw new RowError(t.missingName);
    if (rawPhone && !phone) throw new RowError(t.invalidPhone(rawPhone));
    if (!phone && !email) throw new RowError(t.phoneOrEmail);

    const levelName = pick(row, A.level);
    const level = levelName ? await this.prisma.level.findFirst({ where: { name: { equals: levelName, mode: 'insensitive' } } }) : null;
    const sourceName = pick(row, A.source);
    const source = sourceName
      ? await this.prisma.leadSource.findFirst({ where: { OR: [{ code: sourceName.toUpperCase() }, { name: { equals: sourceName, mode: 'insensitive' } }] } })
      : null;
    const birth = parseDateTime(pick(row, A.birthDate), tz);
    const birthDate = birth ? new Date(`${birth.toISODate()}T00:00:00Z`) : null;
    const lastVisit = parseDateTime(pick(row, A.lastVisit), tz);
    const visitCount = altegio ? (parseAmount(pick(row, A.visits)) ?? 0) : 0;
    const notesParts = [pick(row, A.notes)];
    if (altegio) {
      const visits = pick(row, A.visits);
      const spent = pick(row, A.spent);
      if (visits || spent) notesParts.push(`Altegio history: ${visits || '?'} visits${spent ? `, spent ${spent}` : ''}.`);
    }
    const notes = notesParts.filter(Boolean).join('\n') || null;
    const tags = pick(row, A.tags)
      .split(/[,;]/)
      .map((t) => t.trim())
      .filter(Boolean);
    const marketing = /^(yes|да|true|1)$/i.test(pick(row, A.marketing));

    const existing =
      (phone ? await this.prisma.client.findUnique({ where: { phone } }) : null) ??
      // Friends and families share an email: with two different phone numbers they are two people.
      (email ? await this.prisma.client.findFirst({ where: { email: { equals: email, mode: 'insensitive' }, ...(phone ? { phone: null } : {}) } }) : null);
    if (dryRun) return existing ? 'updated' : 'created';

    const client = existing
      ? await this.prisma.client.update({
          where: { id: existing.id },
          data: {
            lastName: existing.lastName ?? (lastName || null),
            email: existing.email ?? email,
            phone: existing.phone ?? phone,
            birthDate: existing.birthDate ?? birthDate,
            levelId: existing.levelId ?? level?.id ?? null,
            sourceId: existing.sourceId ?? source?.id ?? null,
            notes: existing.notes ? (notes && !existing.notes.includes(notes) ? `${existing.notes}\n${notes}` : existing.notes) : notes,
            lastVisitAt: existing.lastVisitAt ?? lastVisit?.toJSDate() ?? null,
          },
        })
      : await this.prisma.client.create({
          data: {
            firstName,
            lastName: lastName || null,
            phone,
            email,
            birthDate,
            category: mapCategory(pick(row, A.category)),
            levelId: level?.id ?? null,
            sourceId: source?.id ?? null,
            notes,
            lastVisitAt: lastVisit?.toJSDate() ?? null,
            marketingConsent: marketing,
            marketingConsentAt: marketing ? this.clock.now() : null,
            externalRef: altegio ? 'altegio' : 'csv',
          },
        });
    for (const name of tags) {
      const tag = await this.prisma.crmTag.upsert({ where: { name }, create: { name }, update: {} });
      await this.prisma.clientTag.upsert({ where: { clientId_tagId: { clientId: client.id, tagId: tag.id } }, create: { clientId: client.id, tagId: tag.id }, update: {} });
    }
    if (!existing) {
      await this.pipeline.ensureLead(client.id);
      await this.prisma.clientActivity.create({ data: { clientId: client.id, type: 'client.imported', title: `Imported from ${altegio ? 'Altegio' : 'CSV'}` } });
    }
    if (altegio && (visitCount > 0 || lastVisit)) await this.placeInFunnel(client.id, client.lastVisitAt, run);
    return existing ? 'updated' : 'created';
  }

  /** People who already come to the club must not show up in the CRM as new leads. */
  private async placeInFunnel(clientId: string, lastVisitAt: Date | null, run: ImportRun, hasMembership = false): Promise<void> {
    const lead = await this.pipeline.ensureLead(clientId);
    const { inactiveAfterDays } = await this.settings.get('crm');
    const recent = !!lastVisitAt && lastVisitAt.getTime() > run.now.getTime() - inactiveAfterDays * 86_400_000;
    const stage = hasMembership || recent ? 'ACTIVE_CLIENT' : 'INACTIVE';
    // An active membership also brings back someone an earlier file left as inactive.
    if (NOT_CUSTOMER_YET.includes(lead.stage) || (stage === 'ACTIVE_CLIENT' && lead.stage === 'INACTIVE')) {
      await this.pipeline.setStage(lead, stage, IMPORT_REASON, run.actorId);
    }
  }

  /** Altegio writes numbers of other countries without the leading "+". */
  private readPhone(raw: string): string | null {
    return normalizePhone(raw) ?? (/^\d{11,15}$/.test(raw.trim()) ? normalizePhone(`+${raw.trim()}`) : null);
  }

  private phoneOf(row: Row, run: ImportRun): string {
    const client = pick(row, A.firstName);
    const raw = pick(row, A.phone) || (LOOKS_LIKE_PHONE.test(client) ? client : '');
    if (!raw) throw new RowError(run.t.missingPhone);
    const phone = this.readPhone(raw);
    if (!phone) throw new RowError(run.t.invalidPhone(raw));
    return phone;
  }

  private async clientByPhone(phone: string, row: Row): Promise<Client> {
    const existing = await this.prisma.client.findUnique({ where: { phone } });
    if (existing) return existing;
    const name = pick(row, A.firstName);
    const [first, ...rest] = (name && !LOOKS_LIKE_PHONE.test(name) ? name : 'Imported client').split(/\s+/);
    const client = await this.prisma.client.create({ data: { firstName: first, lastName: rest.join(' ') || null, phone, externalRef: 'altegio' } });
    await this.pipeline.ensureLead(client.id);
    return client;
  }

  // ─── Memberships ───

  /**
   * The Altegio report has a line per write-off: the first one describes the membership, the next
   * ones only have the date and place of the write-off. They become one row with their number and first date.
   */
  private groupWriteOffs(rows: Table['rows'], tz: string): Table['rows'] {
    if (!rows.length || !hasColumn(Object.keys(rows[0].data), A.writtenOffAt)) return rows;
    const out: Table['rows'] = [];
    let used = 0;
    let first: DateTime | null = null;
    for (const { line, data } of rows) {
      const writtenOffAt = pick(data, A.writtenOffAt);
      if (!out.length || pick(data, A.membershipNumber) || pick(data, A.membershipName) || pick(data, A.status)) {
        used = 0;
        first = null;
        out.push({ line, data: { ...data } });
      }
      const at = parseDateTime(writtenOffAt, tz);
      if (at && (!first || at < first)) first = at;
      used += writtenOffAt ? 1 : 0;
      Object.assign(out[out.length - 1].data, { [WRITE_OFFS]: String(used), [FIRST_WRITE_OFF]: first?.toFormat('dd.MM.yyyy HH:mm') ?? '' });
    }
    return out;
  }

  /** How many visits memberships of each type usually have; single ones may have been changed by hand. */
  private usualVisits(rows: Row[]): Map<string, number> {
    const seen = new Map<string, Map<number, number>>();
    for (const row of rows) {
      const visits = this.readBalance(row);
      if (!visits?.total) continue;
      const type = words(pick(row, A.membershipName)).join(' ');
      const totals = seen.get(type) ?? new Map<number, number>();
      seen.set(type, totals.set(visits.total, (totals.get(visits.total) ?? 0) + 1));
    }
    return new Map([...seen].map(([type, totals]) => [type, [...totals].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0]]));
  }

  /** Visits that are left and, when the file allows it, how many there were. */
  private readBalance(row: Row): { remaining: number; total: number | null } | null {
    const listedTotal = parseBalance(pick(row, A.visitsTotal))?.remaining ?? null;
    const used = parseBalance(pick(row, A.visitsUsed))?.remaining ?? null;
    const raw = pick(row, A.balance);
    if (!raw) return listedTotal !== null && used !== null && used <= listedTotal ? { remaining: listedTotal - used, total: listedTotal } : null;
    const balance = parseBalance(raw);
    return balance && { remaining: balance.remaining, total: balance.total ?? listedTotal ?? (used !== null ? balance.remaining + used : null) };
  }

  /** A membership that is still valid and has visits left → the same membership here, with the same balance. */
  private async importMembership(row: Row, run: ImportRun): Promise<Outcome> {
    const { t, tz, now } = run;
    const state = parseMembershipState(pick(row, A.status));
    const name = pick(row, A.membershipName);
    const sold = parseDateTime(pick(row, A.soldAt), tz);
    const number = pick(row, A.membershipNumber);
    const key = number ? `altegio:${number}` : `altegio:${this.phoneOf(row, run)}:${words(name).join('-')}:${sold?.toISODate() ?? ''}`;
    const seen = (run.refs.get(key) ?? 0) + 1;
    run.refs.set(key, seen);
    const externalRef = seen === 1 ? key : `${key}#${seen}`;
    const existing = await this.prisma.membership.findUnique({ where: { externalRef }, select: { id: true, visitsRemaining: true } });
    const sync = async (visitsRemaining: number, validity?: ImportedValidity): Promise<Outcome> => {
      const target = { visitsRemaining, validity, reason: IMPORT_REASON, actorUserId: run.actorId };
      const synced = await this.prisma.transaction((tx) => this.memberships.syncExternal(tx, existing!.id, target, run.dryRun));
      if (!synced) throw new RowError(t.usedHere);
      return synced === 'updated' ? 'updated' : 'skipped';
    };
    const inactive = async (): Promise<Outcome> => {
      run.counts.inactive += 1;
      // Transferred by an earlier file and used up or expired in Altegio since then.
      return existing && existing.visitsRemaining > 0 ? sync(0) : 'skipped';
    };
    if (state === 'INACTIVE') return inactive();
    const balance = this.readBalance(row);
    if (!balance) throw new RowError(t.noBalance(pick(row, A.balance)));
    if (balance.remaining === 0) return inactive();

    const activated = parseDateTime(pick(row, A.activatedAt), tz);
    const rawValidity = pick(row, A.validity);
    // Without an expiry date in the file a frozen one must not pass for expired.
    if (state === 'FROZEN' && !rawValidity) throw new RowError(t.frozen);
    const firstVisit = parseDateTime(row[FIRST_WRITE_OFF] ?? '', tz) ?? activated;
    const byRule = !rawValidity && run.validDays ? run.validDays : null;
    const ruleEnd = byRule && firstVisit ? DateTime.fromJSDate(computeMembershipExpiry(firstVisit.toJSDate(), byRule, tz), { zone: tz }) : null;
    // Used, but the file does not say when it began.
    const unknownStart = !!byRule && !firstVisit && balance.total !== null && balance.total > balance.remaining;
    const notStarted = !!byRule && !firstVisit && !unknownStart;
    const ruleApplies = !!ruleEnd && ruleEnd.toJSDate() > now;
    if (byRule && !notStarted && !ruleApplies && !run.validUntil) throw new RowError(ruleEnd ? t.firstVisitExpiryOver(ruleEnd.toFormat('dd.MM.yyyy')) : t.firstVisitUnknown);
    const chosen = ruleApplies ? ruleEnd : run.validUntil;
    const validity = rawValidity || !chosen ? parseValidity(rawValidity, tz, activated ?? sold) : { start: null, end: chosen };
    if (!notStarted && !validity) throw new RowError(t.noExpiry(rawValidity));
    const expiresAt = notStarted ? NOT_STARTED_EXPIRY : validity!.end.toJSDate();
    if (expiresAt <= now) return inactive();
    if (state === 'FROZEN') throw new RowError(t.frozen);
    if (!name) throw new RowError(t.noMembershipName);
    const phone = this.phoneOf(row, run);
    if (!rawValidity) run.counts[notStarted ? 'notStarted' : ruleApplies ? 'firstVisitExpiry' : 'sharedExpiry'] += 1;
    const imported: ImportedValidity = notStarted
      ? { validityDays: byRule, expiresAt, firstSessionAt: null }
      : { validityDays: null, expiresAt, firstSessionAt: firstVisit?.toJSDate() ?? null };

    const visitsTotal = Math.max(balance.total ?? visitsInName(name) ?? balance.remaining, balance.remaining);
    const price = parseAmount(pick(row, A.cost)) ?? 0;
    if (existing) return sync(balance.remaining, imported);
    const starts = (activated ?? validity?.start ?? sold)?.toJSDate() ?? now;
    const startsAt = starts < expiresAt ? starts : now;
    const plan = await this.planFor(name, run.visitsByType.get(words(name).join(' ')) ?? visitsTotal, price, byRule ?? Math.max(1, Math.round((expiresAt.getTime() - startsAt.getTime()) / 86_400_000)), run);
    if (run.dryRun || !plan) return 'created';

    const client = await this.clientByPhone(phone, row);
    await this.prisma.transaction((tx) =>
      this.memberships.importExternal(tx, {
        externalRef,
        clientId: client.id,
        plan,
        planName: name,
        startsAt,
        validity: imported,
        visitsTotal,
        visitsRemaining: balance.remaining,
        price,
        soldAt: sold && sold.toJSDate() <= now ? sold.toJSDate() : null,
        reason: IMPORT_REASON,
        actorUserId: run.actorId,
      }),
    );
    await this.placeInFunnel(client.id, client.lastVisitAt, run, true);
    return 'created';
  }

  /** The club's plan with the same name (and number of visits), or a hidden plan made for this Altegio type. */
  private async planFor(name: string, visits: number, price: number, validityDays: number, run: ImportRun): Promise<MembershipPlan | null> {
    const code = `ALTEGIO-${createHash('sha1').update(words(name).join(' ')).digest('hex').slice(0, 8).toUpperCase()}`;
    const inName = words(name);
    const imported = run.plans.find((p) => p.code === code);
    const own = run.plans.filter((p) => !p.code.startsWith('ALTEGIO-'));
    const same = own.filter((p) => words(p.name).join(' ') === inName.join(' '));
    const similar = own.filter((p) => p.visits === visits && words(p.name).every((w) => inName.includes(w)));
    const match = imported ?? (same.length === 1 ? same[0] : similar.length === 1 ? similar[0] : null);
    if (match) {
      run.remarks.add(match === imported ? run.t.planCreated(name) : run.t.planMatched(name, match.name));
      return match;
    }
    run.remarks.add(run.t.planCreated(name));
    if (run.dryRun) return null;
    const program = await this.catalog.defaultProgram();
    const plan = await this.prisma.membershipPlan.create({
      data: { programId: program.id, code, name, visits, price, validityDays, isActive: false, isPublic: false, sortOrder: 1000 },
    });
    run.plans.push(plan);
    return plan;
  }

  // ─── Visits and upcoming bookings ───

  /** Altegio record → history (session, booking, attendance; memberships untouched) or, if it is still ahead, a real booking. */
  private async importVisit(row: Row, run: ImportRun): Promise<Outcome> {
    const { t, tz } = run;
    const phone = this.phoneOf(row, run);
    const date = pick(row, A.date);
    const time = pick(row, A.time);
    const start = parseDateTime(date, tz, time);
    if (!start) throw new RowError(t.invalidDate(`${date} ${time}`.trim()));
    const startsAt = start.toJSDate();
    const record = parseRecordStatus(pick(row, A.status), pick(row, A.deleted));
    if (startsAt > run.now) return this.importUpcoming(row, run, phone, startsAt, record);

    const status = record === 'NO_SHOW' || record === 'CANCELLED' ? record : 'ATTENDED';
    const knownClient = await this.prisma.client.findUnique({ where: { phone }, select: { id: true } });
    const knownTeacher = this.findTeacher(pick(row, A.staff), run);
    if (knownClient) {
      const here = await this.prisma.booking.findFirst({
        where: { clientId: knownClient.id, session: { startsAt, ...(knownTeacher ? { teacherId: knownTeacher.id } : {}) } },
        select: { id: true },
      });
      if (here) return 'skipped';
    }
    if (status === 'ATTENDED' && record !== 'ATTENDED') run.counts.pastUnmarked += 1;
    const teacher = knownTeacher ?? (await this.createTeacher(pick(row, A.staff), run));
    const existing = !teacher && pick(row, A.staff) ? null : await this.prisma.session.findFirst({ where: { startsAt, teacherId: teacher?.id ?? null } });
    // Checked before anything is saved, so the preview reports the same problems as the import.
    const minutes = existing ? 0 : await this.freeMinutes(row, run, startsAt, teacher);
    if (run.dryRun) return 'created';

    const client = await this.clientByPhone(phone, row);
    const session = existing ?? (await this.createSession(row, run, startsAt, teacher, minutes));
    const booking = await this.prisma.booking.create({
      data: {
        sessionId: session.id,
        clientId: client.id,
        kind: 'COMPLIMENTARY',
        source: 'IMPORT',
        status,
        activeSlot: status === 'CANCELLED' ? null : true,
        bookedAt: startsAt,
        cancelledAt: status === 'CANCELLED' ? startsAt : null,
        notes: IMPORT_REASON,
      },
    });
    if (status !== 'CANCELLED') {
      await this.prisma.attendance.create({
        data: { bookingId: booking.id, sessionId: session.id, clientId: client.id, status: status === 'ATTENDED' ? 'PRESENT' : 'ABSENT', method: 'AUTO', markedAt: startsAt },
      });
    }
    if (status === 'ATTENDED' && (!client.lastVisitAt || client.lastVisitAt < startsAt)) {
      await this.prisma.client.update({ where: { id: client.id }, data: { lastVisitAt: startsAt } });
      await this.placeInFunnel(client.id, startsAt, run);
    }
    return 'created';
  }

  /**
   * A booking that is still ahead becomes a real one: it takes a seat and a visit. Altegio
   * deducts the visit only on arrival, while here it is held from the moment of booking.
   */
  private async importUpcoming(row: Row, run: ImportRun, phone: string, startsAt: Date, record: string): Promise<Outcome> {
    const { t, tz } = run;
    if (localClock(startsAt, tz) === '00:00') throw new RowError(t.noTime);
    const when = formatSessionTime(startsAt, tz, requestLocale());
    const staff = pick(row, A.staff);
    const knownTeacher = this.findTeacher(staff, run);
    const sameTime = await this.prisma.session.findMany({ where: { startsAt, status: 'SCHEDULED' } });
    const candidates = staff ? sameTime.filter((s) => s.teacherId === (knownTeacher?.id ?? '-')) : sameTime;
    if (candidates.length > 1) throw new RowError(t.manySessions(when));
    const planned = candidates[0] ?? null;

    const known = await this.prisma.client.findUnique({ where: { phone } });
    if (known) {
      const bookings = await this.prisma.booking.findMany({
        where: { clientId: known.id, session: { startsAt, status: 'SCHEDULED' } },
        orderBy: { activeSlot: 'asc' },
      });
      const here = bookings.find((b) => b.sessionId === planned?.id);
      if (record === 'CANCELLED') {
        if (here?.status === 'BOOKED') throw new RowError(t.cancelledThere);
        return 'skipped';
      }
      if (here) {
        // Cancelled here after the first import, or already transferred.
        if (record !== 'CONFIRMED' || here.confirmedAt || here.status !== 'BOOKED') return 'skipped';
        if (!run.dryRun) await this.prisma.booking.update({ where: { id: here.id }, data: { confirmedAt: run.now, confirmationSource: 'SYSTEM' } });
        return 'updated';
      }
      if (bookings.some((b) => b.status === 'BOOKED')) throw new RowError(t.otherSessionThen);
    } else if (record === 'CANCELLED') {
      return 'skipped';
    }

    const teacher = knownTeacher ?? (await this.createTeacher(staff, run));
    const minutes = planned ? 0 : await this.freeMinutes(row, run, startsAt, teacher);
    if (!planned) {
      run.newSessions.add(`${startsAt.toISOString()}|${words(staff).join(' ')}`);
    }
    if (run.dryRun) {
      const membership = known ? await this.membershipFor(known.id, startsAt, run) : null;
      if (membership) run.previewVisits.set(membership.id, (run.previewVisits.get(membership.id) ?? 0) + 1);
      run.counts[membership ? 'futureWithVisit' : 'futureFree'] += 1;
      return 'created';
    }

    const client = known ?? (await this.clientByPhone(phone, row));
    const session = planned ?? (await this.createSession(row, run, startsAt, teacher, minutes));
    const membership = await this.membershipFor(client.id, startsAt, run);
    await this.prisma.transaction(async (tx) => {
      await lockRows(tx, 'clients', [client.id]);
      await lockRows(tx, 'sessions', [session.id]);
      const booked = await tx.booking.count({ where: { sessionId: session.id, activeSlot: true } });
      const booking = await tx.booking.create({
        data: {
          sessionId: session.id,
          clientId: client.id,
          membershipId: membership?.id ?? null,
          kind: membership ? 'MEMBERSHIP' : 'COMPLIMENTARY',
          source: 'IMPORT',
          bookedById: run.actorId,
          bookedAt: run.now,
          visitDeducted: !!membership,
          capacityOverride: booked >= session.capacity,
          confirmedAt: record === 'CONFIRMED' ? run.now : null,
          confirmationSource: record === 'CONFIRMED' ? 'SYSTEM' : null,
          notes: IMPORT_REASON,
        },
      });
      if (membership) {
        await this.ledger.post(tx, {
          membershipId: membership.id,
          type: 'BOOKING',
          delta: -1,
          bookingId: booking.id,
          reason: `${session.title ?? 'Speaking Club'}, ${formatSessionTime(startsAt, tz)}`,
          createdById: run.actorId,
          insufficientError: 'BOOKING_NO_VISITS_LEFT',
        });
      }
    });
    run.counts[membership ? 'futureWithVisit' : 'futureFree'] += 1;
    return 'created';
  }

  /** The membership a booking on this date would use: valid on that day, with a visit left, expiring first. */
  private async membershipFor(clientId: string, startsAt: Date, run: ImportRun) {
    const rows = await this.prisma.membership.findMany({
      where: { clientId, status: 'ACTIVE', visitsRemaining: { gt: 0 }, startsAt: { lte: startsAt }, expiresAt: { gte: startsAt } },
      orderBy: { expiresAt: 'asc' },
      select: { id: true, visitsRemaining: true },
    });
    return rows.find((m) => m.visitsRemaining > (run.previewVisits.get(m.id) ?? 0)) ?? null;
  }

  /** By full name in any order; by first name only when that leaves exactly one teacher. */
  private findTeacher(staff: string, run: ImportRun): Teacher | null {
    const name = words(staff);
    if (!name.length) return null;
    const full = run.teachers.filter((x) => words(fullName(x.firstName, x.lastName)).sort().join(' ') === [...name].sort().join(' '));
    if (full.length) return full[0];
    const byFirstName = run.teachers.filter((x) => name.includes(words(x.firstName).join(' ')) && (name.length === 1 || !x.lastName));
    return byFirstName.length === 1 ? byFirstName[0] : null;
  }

  private async createTeacher(staff: string, run: ImportRun): Promise<Teacher | null> {
    if (!staff) return null;
    run.remarks.add(run.t.teacherCreated(staff));
    if (run.dryRun) return null;
    const [first, ...rest] = staff.split(/\s+/);
    const teacher = await this.prisma.teacher.create({ data: { firstName: first, lastName: rest.join(' ') || null, isActive: false, headline: IMPORT_REASON } });
    run.teachers.push(teacher);
    return teacher;
  }

  private async durationOf(row: Row): Promise<number> {
    return parseDuration(pick(row, A.duration)) ?? (await this.settings.get('sessions')).defaultDurationMinutes;
  }

  /** When each teacher starts a session according to the file. */
  private collectStarts(rows: Row[], run: ImportRun): void {
    const byTeacher = new Map<string, Set<number>>();
    for (const row of rows) {
      const staff = pick(row, A.staff);
      const start = parseDateTime(pick(row, A.date), run.tz, pick(row, A.time));
      if (!staff || !start) continue;
      const upcoming = start.toJSDate() > run.now;
      if (upcoming && parseRecordStatus(pick(row, A.status), pick(row, A.deleted)) === 'CANCELLED') continue;
      const key = this.findTeacher(staff, run)?.id ?? words(staff).sort().join(' ');
      const starts = byTeacher.get(key) ?? new Set<number>();
      byTeacher.set(key, starts.add(start.toMillis()));
      run.starts.set(staff, starts);
    }
  }

  /**
   * How long the session can last. The file may not say, so a session never runs into the
   * teacher's next one: sessions an hour apart last an hour, not the default 90 minutes.
   */
  private async freeMinutes(row: Row, run: ImportRun, startsAt: Date, teacher: Teacher | null): Promise<number> {
    const wanted = await this.durationOf(row);
    const staff = pick(row, A.staff);
    if (!staff) return wanted;
    const start = startsAt.getTime();
    const end = start + wanted * 60_000;
    const next = [...(run.starts.get(staff) ?? [])].filter((x) => x > start && x < end);
    let busy = false;
    if (teacher) {
      const others = await this.prisma.session.findMany({
        where: { teacherId: teacher.id, status: 'SCHEDULED', startsAt: { lt: new Date(end) }, endsAt: { gt: startsAt } },
        select: { startsAt: true },
      });
      busy = others.some((s) => s.startsAt <= startsAt);
      next.push(...others.map((s) => s.startsAt.getTime()).filter((x) => x > start));
    }
    const minutes = Math.floor((Math.min(end, ...next) - start) / 60_000);
    // An upcoming session squeezed into a few minutes means that the two schedules differ.
    if (busy || (startsAt > run.now && minutes < Math.min(wanted, MIN_UPCOMING_MINUTES))) {
      throw new RowError(run.t.teacherBusy(teacher ? fullName(teacher.firstName, teacher.lastName) : staff, formatSessionTime(startsAt, run.tz, requestLocale())));
    }
    return minutes;
  }

  private async createSession(row: Row, run: ImportRun, startsAt: Date, teacher: Teacher | null, minutes: number) {
    const [program, location, sessions] = await Promise.all([this.catalog.defaultProgram(), this.catalog.defaultLocation(), this.settings.get('sessions')]);
    return this.prisma.session.create({
      data: {
        programId: program.id,
        locationId: location.id,
        teacherId: teacher?.id ?? null,
        title: pick(row, A.service) || null,
        startsAt,
        endsAt: new Date(startsAt.getTime() + minutes * 60_000),
        capacity: sessions.defaultCapacity,
        attendanceFinalizedAt: startsAt <= run.now ? run.now : null,
      },
    });
  }

  /** Historical payment → PAID payment record (provider "import"); duplicates are skipped. */
  private async importPayment(row: Row, run: ImportRun): Promise<Outcome> {
    const { tz, dryRun, t } = run;
    const phone = this.phoneOf(row, run);
    const amount = parseAmount(pick(row, A.amount));
    if (amount === null || amount <= 0) throw new RowError(t.invalidAmount(pick(row, A.amount)));
    const paid = parseDateTime(pick(row, A.date), tz, pick(row, A.time));
    if (!paid) throw new RowError(t.invalidDate(pick(row, A.date)));
    const client = await this.prisma.client.findUnique({ where: { phone } });
    if (!client) throw new RowError(t.noClient(phone));
    const methodRaw = pick(row, A.method).toLowerCase();
    const code = /(kaspi|каспи)/.test(methodRaw) ? 'KASPI' : /(нал|cash)/.test(methodRaw) ? 'CASH' : /(card|карт)/.test(methodRaw) ? 'CARD' : /(перевод|transfer)/.test(methodRaw) ? 'BANK_TRANSFER' : 'OTHER';
    const method = await this.prisma.paymentMethod.findUnique({ where: { code } });
    if (!method) throw new RowError(t.noMethod(code));
    const dayStart = paid.startOf('day').toJSDate();
    const dayEnd = paid.endOf('day').toJSDate();
    const duplicate = await this.prisma.payment.findFirst({ where: { clientId: client.id, amount, paidAt: { gte: dayStart, lte: dayEnd } } });
    if (duplicate) return 'skipped';
    if (dryRun) return 'created';
    await this.prisma.payment.create({
      data: {
        clientId: client.id,
        amount,
        productType: 'OTHER',
        description: pick(row, A.description) || 'Imported from Altegio',
        methodId: method.id,
        status: 'PAID',
        provider: 'import',
        paidAt: paid.toJSDate(),
        notes: 'Imported from Altegio',
      },
    });
    return 'created';
  }
}
