import ExcelJS from 'exceljs';
import { at, Factory } from '../helpers/factory';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createTestApp, flushNotifications, TestApp } from '../helpers/test-app';

type Result = { created: number; updated: number; skipped: number; errors: Array<{ row: number; message: string }>; notes: string[]; columns: { recognized: string[]; ignored: string[] } };

/** Moving the club from Altegio: clients, memberships with their balance, history and upcoming bookings. */
describe('Altegio import', () => {
  let t: TestApp;
  let f: Factory;

  beforeAll(async () => {
    t = await createTestApp();
    t.clock.set(at('2026-12-29 12:00'));
    f = await new Factory(t).init();
  });
  afterAll(async () => t.close());

  async function xlsx(rows: unknown[][]): Promise<Buffer> {
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet('Export');
    rows.forEach((r) => sheet.addRow(r));
    return Buffer.from(await book.xlsx.writeBuffer());
  }
  const send = (kind: string, file: Buffer, name: string, dryRun: boolean) =>
    t.http().post(`/api/admin/imports/${kind}?dryRun=${dryRun}`).set(f.admin.auth()).set('Accept-Language', 'ru').attach('file', file, name);
  const run = async (kind: string, rows: unknown[][], dryRun = false): Promise<Result> => (await send(kind, await xlsx(rows), 'export.xlsx', dryRun).expect(200)).body;
  const client = (phone: string) => t.prisma.client.findUniqueOrThrow({ where: { phone }, include: { lead: true, memberships: { include: { plan: true } }, bookings: { include: { session: true } } } });

  const MEMBERSHIPS = [
    ['Отчёт по абонементам'],
    ['Период: 01.11.2026 - 29.12.2026'],
    [],
    ['Номер', 'Тип абонемента', 'Клиент', 'Телефон', 'Баланс', 'Статус', 'Срок действия', 'Дата продажи', 'Стоимость', 'Филиал'],
    ['1001', 'STANDARD', 'Айгерим Садыкова', 77015550001, '5 / 8', 'Активирован', '15.01.2027', new Date(Date.UTC(2026, 11, 11, 15, 0)), 26000, 'Алматы'],
    ['1002', 'Утренний клуб 4 занятия', 'Данияр', '8 701 555 00 02', 1, 'Активирован', '10.01.2027', '06.12.2026', '15 000,00 ₸', 'Алматы'],
    ['1003', 'STANDARD', 'Old Client', '+77015550003', 3, 'Активирован', '01.12.2026', '27.10.2026', 26000, 'Алматы'],
    ['1004', 'STANDARD', 'Spent Client', '+77015550004', 0, 'Использован', '20.01.2027', '16.12.2026', 26000, 'Алматы'],
    ['1005', 'STANDARD', 'Frozen Client', '+77015550005', 4, 'Заморожен', '20.01.2027', '16.12.2026', 26000, 'Алматы'],
    ['1006', 'STANDARD', 'No Phone', '', 4, 'Активирован', '20.01.2027', '16.12.2026', 26000, 'Алматы'],
    ['Итого', '', '', '', 17],
  ];

  it('reads a windows-1251 client list, keeps birthdays and does not turn members into new leads', async () => {
    const csv = 'Имя;Телефон;Дата рождения;Количество визитов;Последний визит\r\nАйгерим Садыкова;+7 701 555 00 01;01.05.1995;12;20.12.2026\r\nБывший Клиент;+7 701 555 00 09;;7;01.03.2026\r\nНовый Человек;+7 701 555 00 10;;0;\r\n';
    const cp1251 = Buffer.from([...csv].map((ch) => {
      const c = ch.charCodeAt(0);
      if (c < 128) return c;
      if (ch === 'ё') return 0xb8;
      return c - 0x410 + 0xc0;
    }));
    const res = (await send('altegio-clients', cp1251, 'clients.csv', false).expect(200)).body as Result;
    expect(res).toMatchObject({ created: 3, errors: [] });
    const a = await client('+77015550001');
    expect(a).toMatchObject({ firstName: 'Айгерим', lastName: 'Садыкова', lead: { stage: 'ACTIVE_CLIENT' } });
    expect(a.birthDate?.toISOString().slice(0, 10)).toBe('1995-05-01');
    expect((await client('+77015550009')).lead?.stage).toBe('INACTIVE');
    expect((await client('+77015550010')).lead?.stage).toBe('NEW_LEAD');
  });

  it('previews memberships without saving anything', async () => {
    const before = await t.prisma.membership.count();
    const res = await run('altegio-memberships', MEMBERSHIPS, true);
    expect(res).toMatchObject({ created: 2, updated: 0, skipped: 4 });
    expect(res.errors.map((e) => e.row)).toEqual([9, 10]);
    expect(res.errors[0].message).toContain('заморожен');
    expect(res.errors[1].message).toBe('Нет номера телефона');
    expect(res.notes.join('\n')).toContain('«Утренний клуб 4 занятия» нет среди ваших тарифов');
    expect(res.notes.join('\n')).toContain('возвращены: 2');
    expect(res.columns.ignored).toEqual(['Филиал']);
    expect(await t.prisma.membership.count()).toBe(before);
    expect(await t.prisma.membershipPlan.count({ where: { code: { startsWith: 'ALTEGIO-' } } })).toBe(0);
  });

  it('transfers memberships with the visits that are left, silently and without revenue', async () => {
    expect(await run('altegio-memberships', MEMBERSHIPS)).toMatchObject({ created: 2, skipped: 4 });
    const a = await client('+77015550001');
    expect(a.memberships).toHaveLength(1);
    const m = a.memberships[0];
    expect(m).toMatchObject({ planName: 'STANDARD', visitsTotal: 8, price: 26000, externalRef: 'altegio:1001', planId: f.baseline.plans.STANDARD });
    expect(m.expiresAt.toISOString()).toBe('2027-01-15T18:59:59.999Z');
    expect(m.createdAt.toISOString()).toBe(at('2026-12-11 15:00').toISOString());
    expect(await f.visitsRemaining(m.id)).toBe(5);

    const b = await client('+77015550002');
    expect(b.lead?.stage).toBe('ACTIVE_CLIENT');
    expect(b.memberships[0]).toMatchObject({ visitsTotal: 4, visitsRemaining: 1, price: 15000, plan: { isActive: false, isPublic: false, visits: 4 } });
    expect(await t.prisma.payment.count()).toBe(0);
    await flushNotifications(t);
    expect(await t.prisma.notification.count({ where: { user: { client: { isNot: null } } } })).toBe(0);
  });

  it('a second file updates the balance instead of creating duplicates', async () => {
    expect(await run('altegio-memberships', MEMBERSHIPS)).toMatchObject({ created: 0, updated: 0 });
    const newer = MEMBERSHIPS.map((r) => (r[0] === '1001' ? [...r.slice(0, 4), '4 / 8', ...r.slice(5)] : r));
    expect(await run('altegio-memberships', newer, true)).toMatchObject({ created: 0, updated: 1 });
    const m = (await client('+77015550001')).memberships[0];
    expect(await f.visitsRemaining(m.id)).toBe(5);
    expect(await run('altegio-memberships', newer)).toMatchObject({ created: 0, updated: 1 });
    expect(await f.visitsRemaining(m.id)).toBe(4);
  });

  const VISITS = [
    ['Дата', 'Время', 'Клиент', 'Телефон', 'Сотрудник', 'Услуга', 'Длительность', 'Статус'],
    ['20.12.2026', '18:30', 'Айгерим Садыкова', '+77015550001', 'Emma', 'Speaking Club', 90, 'Пришёл'],
    ['22.12.2026', '18:30', 'Данияр', '+77015550002', 'Emma', 'Speaking Club', 90, 'Не пришёл'],
    ['30.12.2026', '18:30', 'Айгерим Садыкова', '+77015550001', 'Emma', 'Speaking Club', 90, 'Подтвердил'],
    ['30.12.2026', '18:30', 'Данияр', '+77015550002', 'Emma', 'Speaking Club', 90, 'Ожидание'],
    ['31.12.2026', '18:30', 'Данияр', '+77015550002', 'Oliver Stone', 'Speaking Club', 90, 'Ожидание'],
    ['31.12.2026', '18:30', 'Айгерим Садыкова', '+77015550001', 'Oliver Stone', 'Speaking Club', 90, 'Отменена'],
  ];

  it('keeps history as history and turns upcoming records into real bookings', async () => {
    const { teacherId } = await f.teacher('Emma');
    const planned = await f.session({ startsAt: at('2026-12-30 18:30'), teacherId });

    const preview = await run('altegio-visits', VISITS, true);
    expect(preview).toMatchObject({ created: 5, skipped: 1, errors: [] });
    const real = await run('altegio-visits', VISITS);
    expect(real).toMatchObject({ created: 5, skipped: 1, errors: [], notes: preview.notes });
    expect(real.notes).toEqual([
      'Преподавателя «Oliver Stone» нет в приложении: для него создаётся скрытый профиль',
      'Будущие записи, за которые списано посещение с абонемента: 2',
      'Будущие записи клиентов без подходящего абонемента (записаны бесплатно, проверьте оплату): 1',
      'Будущие занятия, которых не было в расписании, поэтому они добавлены: 1',
    ]);

    const a = await client('+77015550001');
    expect(a.bookings.map((b) => b.status).sort()).toEqual(['ATTENDED', 'BOOKED']);
    const upcoming = a.bookings.find((b) => b.status === 'BOOKED')!;
    expect(upcoming).toMatchObject({ sessionId: planned, kind: 'MEMBERSHIP', visitDeducted: true });
    expect(upcoming.confirmedAt).not.toBeNull();
    expect(await f.visitsRemaining(a.memberships[0].id)).toBe(3);

    const b = await client('+77015550002');
    const first = b.bookings.find((x) => x.sessionId === planned)!;
    expect(first).toMatchObject({ kind: 'MEMBERSHIP', confirmedAt: null });
    expect(b.bookings.find((x) => x.session.startsAt.getTime() === at('2026-12-31 18:30').getTime())).toMatchObject({ kind: 'COMPLIMENTARY', status: 'BOOKED' });
    expect(await f.visitsRemaining(b.memberships[0].id)).toBe(0);
  });

  it('can be repeated safely before the final switch', async () => {
    expect(await run('altegio-visits', VISITS)).toMatchObject({ created: 0, updated: 0, errors: [] });
    // Altegio still counts 4 visits: the upcoming booking takes one of them here, so nothing changes.
    const newer = MEMBERSHIPS.map((r) => (r[0] === '1001' ? [...r.slice(0, 4), '4 / 8', ...r.slice(5)] : r));
    expect(await run('altegio-memberships', newer)).toMatchObject({ created: 0, updated: 0 });
    const m = (await client('+77015550001')).memberships[0];
    expect(await f.visitsRemaining(m.id)).toBe(3);

    // Once the membership is used here, Altegio no longer overrides it.
    const s = await f.session({ startsAt: at('2027-01-05 18:30') });
    await t.http().post(`/api/admin/sessions/${s}/participants`).set(f.admin.auth()).send({ clientId: m.clientId }).expect(201);
    const res = await run('altegio-memberships', MEMBERSHIPS);
    expect(res.errors.some((e) => e.message.includes('уже пользуются здесь'))).toBe(true);
    expect(await f.visitsRemaining(m.id)).toBe(2);
  });

  it('points out a booking cancelled in Altegio but active here', async () => {
    const cancelled = [VISITS[0], [...VISITS[3].slice(0, 7), 'Отменена']];
    const res = await run('altegio-visits', cancelled);
    expect(res.errors).toEqual([{ row: 2, message: expect.stringContaining('В Altegio запись отменена') }]);
  });

  it('fits sessions that go one after another, and the preview shows the same as the import', async () => {
    const { teacherId } = await f.teacher('Hourly');
    const head = ['Дата', 'Время', 'Клиент', 'Телефон', 'Сотрудник', 'Статус'];
    const rows = [
      head,
      ['15.12.2026', '11:00', 'Данияр', '+77015550002', 'Hourly', 'Пришёл'],
      ['15.12.2026', '10:00', 'Данияр', '+77015550002', 'Hourly', 'Пришёл'],
      ['15.12.2026', '12:00', 'Данияр', '+77015550002', 'Hourly', 'Пришёл'],
    ];
    expect(await run('altegio-visits', rows, true)).toMatchObject({ created: 3, errors: [] });
    expect(await run('altegio-visits', rows)).toMatchObject({ created: 3, errors: [] });
    const lengths = await t.prisma.session.findMany({ where: { teacherId }, orderBy: { startsAt: 'asc' } });
    expect(lengths.map((s) => (s.endsAt.getTime() - s.startsAt.getTime()) / 60_000)).toEqual([60, 60, 90]);

    // The app has a session at 18:30, Altegio says 18:20: somebody has to look at it.
    await f.session({ startsAt: at('2027-01-06 18:30'), teacherId });
    const clash = [head, ['06.01.2027', '18:20', 'Данияр', '+77015550002', 'Hourly', 'Ожидание']];
    for (const dryRun of [true, false]) {
      const res = await run('altegio-visits', clash, dryRun);
      expect(res).toMatchObject({ created: 0, errors: [{ row: 2, message: expect.stringContaining('Hourly') }] });
    }
  });

  it('keeps two people with one email apart', async () => {
    const csv = 'Имя;Сотовый;Email;Количество посещений\nДочь;77035550001;family@example.com;3\nМама;77035550002;family@example.com;2\n';
    const res = (await send('altegio-clients', Buffer.from(csv), 'c.csv', false).expect(200)).body as Result;
    expect(res).toMatchObject({ created: 2, updated: 0, errors: [] });
    expect((await client('+77035550002')).firstName).toBe('Мама');
  });

  describe('the membership report as Altegio exports it', () => {
    // .xls, a line per write-off, the phone in "Клиент", no expiry date.
    const report = readFileSync(join(__dirname, '../fixtures/altegio-memberships.xls'));
    const upload = (file: Buffer, dryRun: boolean, validUntil = '', name = 'Абонементы.xls') =>
      t
        .http()
        .post(`/api/admin/imports/altegio-memberships?dryRun=${dryRun}${validUntil && `&validUntil=${validUntil}`}`)
        .set(f.admin.auth())
        .set('Accept-Language', 'ru')
        .attach('file', file, name);

    it('asks for the expiry date the file does not have', async () => {
      expect((await upload(report, true).expect(400)).body.error.message).toBe('В файле нет срока действия абонементов. Укажите, сколько они действуют');
      expect((await upload(report, true, '2026-12-01').expect(400)).body.error.message).toContain('в будущем');
      await upload(report, true, 'soon').expect(400);
    });

    it('counts the expiry date from the first visit and asks about older memberships that are still active', async () => {
      const get = async (q: string, dryRun = true) =>
        (await t.http().post(`/api/admin/imports/altegio-memberships?dryRun=${dryRun}&${q}`).set(f.admin.auth()).set('Accept-Language', 'ru').attach('file', old, 'old.csv').expect(200)).body as Result;
      const old = Buffer.from(
        'Номер;Тип;Текущий остаток по абонементу;Статус;Клиент;Дата продажи;Дата списания\n' +
          '3001;STANDARD - 28 000;7;Активирован;77045550001;10.12.2026;12.12.2026\n3002;STANDARD - 28 000;2;Активирован;77045550002;26.09.2026;10.10.2026\n' +
          '3003;STANDARD - 28 000;8;Выпущен;77045550003;01.11.2026;\n3004;STANDARD - 28 000;6;Активирован;77045550004;01.11.2026;20.12.2026\n;;;;;;10.12.2026\n',
      );
      expect(await get('validDays=35')).toMatchObject({ created: 3, errors: [{ row: 3, message: expect.stringContaining('14.11.2026') }] });
      const real = await get('validDays=35&validUntil=2027-01-20', false);
      expect(real).toMatchObject({ created: 4, errors: [] });
      expect(real.notes.slice(1)).toEqual(['Абонементы со сроком 35 дн. от первого посещения: 2', 'Абонементы без посещений: 1. Их срок, 35 дн., начнётся с первого занятия в приложении', 'Абонементы, начатые раньше, но ещё действующие в Altegio, со сроком до 20.01.2027: 1']);
      expect((await client('+77045550001')).memberships[0].expiresAt.toISOString()).toBe('2027-01-16T18:59:59.999Z');
      // Lines may come in any order: the earliest write-off is the first visit.
      expect((await client('+77045550004')).memberships[0].expiresAt.toISOString()).toBe('2027-01-14T18:59:59.999Z');
      expect((await client('+77045550002')).memberships[0].expiresAt.toISOString()).toBe('2027-01-20T18:59:59.999Z');
    });

    it('a membership without visits starts with the first session here, whatever a newer file says', async () => {
      const m = (await client('+77045550003')).memberships[0];
      expect(m).toMatchObject({ validityDays: 35, firstSessionAt: null, visitsRemaining: 8 });
      const shown = async () => (await t.http().get(`/api/admin/memberships/${m.id}`).set(f.admin.auth()).expect(200)).body;
      expect(await shown()).toMatchObject({ status: 'ACTIVE', expiresOn: null });
      const again = Buffer.from('Номер;Тип;Текущий остаток по абонементу;Статус;Клиент;Дата продажи;Дата списания\n3003;STANDARD - 28 000;8;Выпущен;77045550003;01.11.2026;\n');
      const send35 = async (file: Buffer) =>
        (await t.http().post('/api/admin/imports/altegio-memberships?dryRun=false&validDays=35').set(f.admin.auth()).attach('file', file, 'm.csv').expect(200)).body as Result;
      expect(await send35(again)).toMatchObject({ created: 0, updated: 0, errors: [] });
      // An upcoming booking brought from Altegio starts it.
      const visits = [['Дата', 'Время', 'Клиент', 'Телефон', 'Сотрудник', 'Статус'], ['08.01.2027', '18:30', 'Ерлан', '+77045550003', 'Hourly', 'Ожидание']];
      expect(await run('altegio-visits', visits)).toMatchObject({ created: 1, errors: [] });
      expect(await shown()).toMatchObject({ expiresOn: '2027-02-12', visitsRemaining: 7 });
      expect(await send35(again)).toMatchObject({ created: 0, updated: 0, errors: [] });
      expect(await shown()).toMatchObject({ expiresOn: '2027-02-12' });
      // The first visit took place in Altegio after all.
      const visited = Buffer.from(again.toString().replace('8;Выпущен', '7;Активирован').replace('01.11.2026;\n', '01.11.2026;28.12.2026\n'));
      expect(await send35(visited)).toMatchObject({ updated: 1, errors: [] });
      expect(await shown()).toMatchObject({ expiresOn: '2027-02-01', visitsRemaining: 6 });
    });

    it('an older membership works until the chosen date and can be extended after it', async () => {
      const m = (await client('+77045550002')).memberships[0];
      const addTo = async (startsAt: Date) =>
        t.http().post(`/api/admin/sessions/${await f.session({ startsAt })}/participants`).set(f.admin.auth()).send({ clientId: m.clientId });
      const extend = (days: number) => t.http().post(`/api/admin/memberships/${m.id}/extend`).set(f.admin.auth()).send({ days, reason: 'Не успел доходить' });
      try {
        t.clock.set(at('2027-01-20 12:00'));
        expect((await addTo(at('2027-01-20 18:30'))).status).toBe(201);
        t.clock.set(at('2027-02-10 12:00'));
        expect((await addTo(at('2027-02-12 18:30'))).body.error.code).toMatch(/MEMBERSHIP/);
        expect((await extend(7).expect(201)).body).toMatchObject({ status: 'ACTIVE', expiresOn: '2027-02-17', visitsRemaining: 1 });
        expect((await addTo(at('2027-02-12 18:30'))).status).toBe(201);
        expect(await f.visitsRemaining(m.id)).toBe(0);
      } finally {
        t.clock.set(at('2026-12-29 12:00'));
      }
    });

    it('transfers what is left of every valid membership', async () => {
      const preview = (await upload(report, true, '2027-01-31').expect(200)).body as Result;
      expect(preview).toMatchObject({ total: 6, created: 3, skipped: 3, errors: [{ message: expect.stringContaining('заморожен') }] });
      const real = (await upload(report, false, '2027-01-31').expect(200)).body as Result;
      expect(real).toMatchObject({ created: 3, notes: preview.notes });
      expect(real.notes).toEqual([
        '«STANDARD - 28 000» соответствует тарифу STANDARD',
        '«IELTS - 50 000» нет среди ваших тарифов: для него создаётся скрытый тариф, он подходит для всех занятий',
        'Абонементы, которым ставится срок до 31.01.2027, потому что в файле его нет: 3',
        'Не перенесены абонементы, которые истекли, закончились или возвращены: 2',
      ]);
      const [first] = (await client('+77025550001')).memberships;
      expect(first).toMatchObject({ visitsRemaining: 5, visitsTotal: 8, price: 28000, externalRef: 'altegio:2001' });
      expect(first.expiresAt.toISOString()).toBe('2027-01-31T18:59:59.999Z');
      // One extra visit was added by hand in Altegio; it is still the STANDARD plan.
      expect((await client('+77025550004')).memberships[0]).toMatchObject({ visitsRemaining: 6, visitsTotal: 9, plan: { code: 'STANDARD' } });
      expect((await client('+8618912345678')).memberships[0]).toMatchObject({ visitsRemaining: 16 });
    });

    it('takes away visits that were used in Altegio after the first import', async () => {
      const csv = 'Номер;Тип;Текущий остаток по абонементу;Статус;Клиент;Дата продажи;Дата списания\n2001;STANDARD - 28 000;0;Баланс исчерпан;77025550001;10.12.2026;12.12.2026\n';
      expect((await upload(Buffer.from(csv), false, '2027-01-31', 'm.csv').expect(200)).body).toMatchObject({ created: 0, updated: 1, errors: [] });
      expect((await client('+77025550001')).memberships[0].visitsRemaining).toBe(0);
    });
  });

  it('explains a wrong file in plain words', async () => {
    const res = await send('altegio-memberships', await xlsx([['Телефон', 'Имя'], ['+77015550001', 'A']]), 'x.xlsx', true).expect(400);
    expect(res.body.error.message).toBe('В файле не найден столбец: остаток посещений, срок действия. Столбцы файла: Телефон, Имя');
  });
});
