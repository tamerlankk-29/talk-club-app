import { NotificationVarsService } from '../../src/modules/notifications/notification-vars.service';
import { SettingsService } from '../../src/modules/settings/settings.service';
import { at, Factory, TestClient } from '../helpers/factory';
import { createTestApp, TestApp } from '../helpers/test-app';

/** "I'm coming": clients confirm, teachers and reception see who did. */
describe('Attendance confirmation', () => {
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
  const confirm = (c: TestClient, id: string) => t.http().post(`/api/bookings/${id}/confirm`).set(c.auth());
  const member = async () => {
    const c = await f.client();
    await f.membership(c.clientId, { visits: 5 });
    return c;
  };

  it('opens 24 hours before the start and shows the teacher who confirmed and who did not', async () => {
    const { teacherId, staff } = await f.teacher('Emma', true);
    const s = await f.session({ startsAt: at('2026-10-07 18:30'), teacherId });
    const [a, b, late] = [await member(), await member(), await member()];
    const [bookingA, bookingB] = [await book(a, s), await book(b, s)];

    const early = await confirm(a, bookingA).expect(409);
    expect(early.body.error.code).toBe('BOOKING_CONFIRMATION_NOT_AVAILABLE');

    t.clock.set(at('2026-10-06 18:30'));
    const asked = await t.http().get(`/api/bookings/${bookingA}`).set(a.auth()).expect(200);
    expect(asked.body.confirmation).toMatchObject({ confirmedAt: null, canConfirm: true });
    const vars = t.get(NotificationVarsService);
    expect((await vars.booking(bookingA))?.confirmNote).toMatchObject({ en: expect.stringContaining('confirm') });

    const done = await confirm(a, bookingA).expect(200);
    expect(done.body.confirmation).toMatchObject({ canConfirm: false });
    expect(done.body.confirmation.confirmedAt).not.toBeNull();
    await confirm(a, bookingA).expect(200); // a second tap changes nothing
    expect((await vars.booking(bookingA))?.confirmNote).toBe('');
    await confirm(a, bookingB).expect(404); // someone else's booking

    // Booking now means coming: no extra question.
    const bookingLate = await book(late, s);
    const own = await t.http().get(`/api/bookings/${bookingLate}`).set(late.auth()).expect(200);
    expect(own.body.confirmation.confirmedAt).not.toBeNull();

    const list = await t.http().get('/api/teacher/sessions?scope=upcoming').set(staff!.auth()).expect(200);
    expect(list.body.find((x: { id: string }) => x.id === s)).toMatchObject({ booked: 3, confirmed: 2, notConfirmed: 1, confirmationEnabled: true });
    const detail = await t.http().get(`/api/teacher/sessions/${s}`).set(staff!.auth()).expect(200);
    const byId = new Map(detail.body.participants.map((p: { bookingId: string; confirmedAt: string | null }) => [p.bookingId, p.confirmedAt]));
    expect(byId.get(bookingA)).not.toBeNull();
    expect(byId.get(bookingB)).toBeNull();
    const admin = await t.http().get(`/api/admin/sessions/${s}`).set(f.admin.auth()).expect(200);
    expect(admin.body).toMatchObject({ confirmationEnabled: true, confirmed: 2 });
  });

  it('lets reception mark and unmark a client, and asks again when the time changes', async () => {
    const s = await f.session({ startsAt: at('2026-10-08 18:30') });
    const c = await member();
    const id = await book(c, s);
    const set = (confirmed: boolean) => t.http().post(`/api/admin/bookings/${id}/confirmation`).set(f.admin.auth()).send({ confirmed });

    expect((await set(true).expect(200)).body.confirmation.confirmedAt).not.toBeNull();
    expect((await set(false).expect(200)).body.confirmation.confirmedAt).toBeNull();
    await t.http().post(`/api/admin/bookings/${id}/confirmation`).set(c.auth()).send({ confirmed: true }).expect(403);

    await set(true).expect(200);
    await t.http().patch(`/api/admin/sessions/${s}`).set(f.admin.auth()).send({ startTime: '19:30' }).expect(200);
    const after = await t.prisma.booking.findUniqueOrThrow({ where: { id } });
    expect(after.confirmedAt).toBeNull();
  });

  it('cannot confirm a cancelled booking or a session that has started', async () => {
    const s = await f.session({ startsAt: at('2026-10-06 12:00') });
    const [a, b] = [await member(), await member()];
    t.clock.set(at('2026-10-05 10:00'));
    const [idA, idB] = [await book(a, s), await book(b, s)];
    await t.http().post(`/api/bookings/${idA}/cancel`).set(a.auth()).send({}).expect(200);
    t.clock.set(at('2026-10-06 11:00'));
    await confirm(a, idA).expect(409);
    t.clock.set(at('2026-10-06 12:00'));
    await confirm(b, idB).expect(409);
  });

  it('disappears when switched off in Settings', async () => {
    await t.get(SettingsService).update('confirmation', { enabled: false }, null);
    const s = await f.session({ startsAt: at('2026-10-05 20:00') });
    const c = await member();
    const id = await book(c, s);
    const res = await t.http().get(`/api/bookings/${id}`).set(c.auth()).expect(200);
    expect(res.body.confirmation).toBeNull();
    await confirm(c, id).expect(409);
    await t.get(SettingsService).update('confirmation', { enabled: true }, null);
  });
});
