import { BaselineBootstrap } from '../../src/database/baseline.bootstrap';
import { at, Factory } from '../helpers/factory';
import { createTestApp, TestApp } from '../helpers/test-app';

/** A new installation starts with the club's own weekly schedule. */
describe('Starting schedule', () => {
  let t: TestApp;
  let f: Factory;

  beforeAll(async () => {
    t = await createTestApp();
    t.clock.set(at('2027-01-04 09:00')); // a Monday
    f = await new Factory(t).init();
    await t.get(BaselineBootstrap).createStartingData();
  });
  afterAll(async () => t.close());

  const week = async () =>
    (await t.http().get(`/api/admin/sessions?from=${at('2027-01-04 00:00').toISOString()}&to=${at('2027-01-11 00:00').toISOString()}`).set(f.admin.auth()).expect(200)).body as Array<{
      localDate: string; startTime: string; endTime: string; teacher: { name: string } | null; levelLabel: string; title: string;
    }>;

  it('has every session of the week, without clashes', async () => {
    const sessions = await week();
    const day = (date: string) =>
      sessions.filter((s) => s.localDate === date).map((s) => `${s.startTime}-${s.endTime} ${s.teacher?.name ?? 'TBA'} ${s.levelLabel}`).sort();
    expect(sessions).toHaveLength(27);
    expect(day('2027-01-04')).toEqual(['12:30-14:00 Kirill Elementary – Pre-Intermediate', '15:00-16:30 Stephen Elementary – Pre-Intermediate', '18:30-20:00 Kirill Pre-Intermediate+']);
    expect(day('2027-01-06')).toContain('18:30-20:00 Joseph Pre-Intermediate+');
    expect(day('2027-01-05')).toEqual(['14:30-16:00 Arseniy Intermediate+', '16:00-17:30 Tully Intermediate+', '18:30-20:00 Arseniy Pre-Intermediate', '18:30-20:00 Joseph Intermediate+']);
    expect(day('2027-01-07')).toContain('18:30-20:00 TBA Intermediate+');
    expect(day('2027-01-09')).toHaveLength(8);
    expect(day('2027-01-10')).toEqual(['12:30-14:00 Haven Pre-Intermediate+', '14:00-15:30 TBA Upper-Intermediate+']);
  });
});
