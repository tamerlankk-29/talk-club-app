import { at, Factory, TestClient } from '../helpers/factory';
import { createTestApp, TestApp } from '../helpers/test-app';

/** Snowfall, traffic: staff let clients cancel until shortly before the start. */
describe('Opening cancellation', () => {
  let t: TestApp;
  let f: Factory;

  beforeAll(async () => {
    t = await createTestApp();
    t.clock.set(at('2026-10-05 10:00'));
    f = await new Factory(t).init();
  });
  afterAll(async () => t.close());
  beforeEach(() => t.clock.set(at('2026-10-05 10:00')));

  const book = async (c: TestClient, sessionId: string): Promise<string> =>
    (await t.http().post(`/api/sessions/${sessionId}/book`).set(c.auth()).send({}).expect(201)).body.booking.id;
  const open = (body: object) => t.http().post('/api/admin/sessions/open-cancellation').set(f.admin.auth()).send(body);
  const cancel = (c: TestClient, id: string) => t.http().post(`/api/bookings/${id}/cancel`).set(c.auth()).send({});
  const booking = async (c: TestClient, id: string) => (await t.http().get(`/api/bookings/${id}`).set(c.auth()).expect(200)).body;
  const member = async () => {
    const c = await f.client();
    return { c, membershipId: await f.membership(c.clientId, { visits: 5 }) };
  };

  it('lets clients cancel for free until an hour before the start and asks them again if they are coming', async () => {
    const s = await f.session({ startsAt: at('2026-10-07 18:30') });
    const [a, b] = [await member(), await member()];
    const [bookingA, bookingB] = [await book(a.c, s), await book(b.c, s)];
    t.clock.set(at('2026-10-07 10:00'));
    await t.http().post(`/api/bookings/${bookingB}/confirm`).set(b.c.auth()).expect(200);
    const blocked = await cancel(a.c, bookingA).expect(409);
    expect(blocked.body.error.code).toBe('BOOKING_LATE_CANCELLATION_FORBIDDEN');

    const res = await open({ sessionIds: [s], cause: 'SNOW' }).expect(200);
    expect(res.body).toEqual({ opened: [s], skipped: [], clientsNotified: 2 });

    const dto = await booking(b.c, bookingB);
    expect(dto.session.cancellationOpenUntil).toBe(at('2026-10-07 17:30').toISOString());
    expect(dto.cancellation).toMatchObject({ canCancel: true, isLate: false, visitWillBeReturned: true, deadline: at('2026-10-07 17:30').toISOString() });
    expect(dto.confirmation).toMatchObject({ confirmedAt: null, canConfirm: true });
    const note = await t.prisma.notification.findFirstOrThrow({ where: { clientId: a.c.clientId, templateKey: 'session.cancellation_open' } });
    expect(note.body).toContain('17:30');
    expect(note.body).toMatch(/snowfall|снегопад|қар/);
    expect(note.body).not.toContain('{{');

    // An answer given after the opening survives a change of the time.
    await t.http().post(`/api/bookings/${bookingB}/confirm`).set(b.c.auth()).expect(200);
    await open({ sessionIds: [s], minutesBefore: 90, notifyClients: false }).expect(200);
    expect((await booking(b.c, bookingB)).confirmation.confirmedAt).not.toBeNull();

    t.clock.set(at('2026-10-07 17:00')); // exactly 90 minutes before
    const done = await cancel(a.c, bookingA).expect(200);
    expect(done.body).toMatchObject({ visitReturned: true, isLate: false, visitsRemaining: 5 });
    t.clock.set(at('2026-10-07 17:01'));
    expect((await cancel(b.c, bookingB).expect(409)).body.error.code).toBe('BOOKING_LATE_CANCELLATION_FORBIDDEN');
  });

  it('does not start a membership when its first session is cancelled in the opened time', async () => {
    const s = await f.session({ startsAt: at('2026-10-07 18:30') });
    const { c } = await member();
    const id = await book(c, s);
    await t.prisma.membership.updateMany({ where: { clientId: c.clientId }, data: { validityDays: 35 } });
    t.clock.set(at('2026-10-07 15:00'));
    await open({ sessionIds: [s] }).expect(200);
    await cancel(c, id).expect(200);
    const m = await t.prisma.membership.findFirstOrThrow({ where: { clientId: c.clientId } });
    expect(m).toMatchObject({ firstSessionAt: null, visitsRemaining: 5 });
  });

  it('opens a whole day at once and skips sessions that are cancelled or too close', async () => {
    const [soon, later, off] = [
      await f.session({ startsAt: at('2026-10-08 12:30') }),
      await f.session({ startsAt: at('2026-10-08 18:30') }),
      await f.session({ startsAt: at('2026-10-08 19:00') }),
    ];
    await t.http().post(`/api/admin/sessions/${off}/cancel`).set(f.admin.auth()).send({ reason: 'Teacher is ill' }).expect(200);
    t.clock.set(at('2026-10-08 11:45'));
    const res = await open({ sessionIds: [soon, later, off] }).expect(200);
    expect(res.body).toMatchObject({ opened: [later], clientsNotified: 0 });
    expect([...res.body.skipped].sort()).toEqual([soon, off].sort());
    expect((await open({ sessionIds: [soon] }).expect(409)).body.error.code).toBe('SESSION_CANCELLATION_TOO_LATE');
    await open({ sessionIds: [soon], minutesBefore: 30 }).expect(200);
  });

  it('can be closed again, ends when the session moves to another day, and needs the permission', async () => {
    const s = await f.session({ startsAt: at('2026-10-09 18:30') });
    const { c } = await member();
    const id = await book(c, s);
    t.clock.set(at('2026-10-09 10:00'));
    await open({ sessionIds: [s], notifyClients: false }).expect(200);
    expect(await t.prisma.notification.count({ where: { clientId: c.clientId, templateKey: 'session.cancellation_open' } })).toBe(0);
    const closed = await t.http().post(`/api/admin/sessions/${s}/close-cancellation`).set(f.admin.auth()).expect(200);
    expect(closed.body.session.cancellationOpenUntil).toBeNull();
    await cancel(c, id).expect(409);

    await open({ sessionIds: [s] }).expect(200);
    await t.http().patch(`/api/admin/sessions/${s}`).set(f.admin.auth()).send({ startTime: '19:00' }).expect(200);
    expect((await booking(c, id)).session.cancellationOpenUntil).toBe(at('2026-10-09 18:00').toISOString());
    await t.http().patch(`/api/admin/sessions/${s}`).set(f.admin.auth()).send({ date: '2026-10-12' }).expect(200);
    expect((await booking(c, id)).session.cancellationOpenUntil).toBeNull();

    await t.http().post('/api/admin/sessions/open-cancellation').set(c.auth()).send({ sessionIds: [s] }).expect(403);
  });
});
