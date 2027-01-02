import type { PrismaClient } from '@prisma/client';
import type { Baseline } from './baseline';

type TeacherName = (typeof CLUB_TEACHERS)[number];

interface ScheduleRow {
  /** ISO weekdays, 1 (Mon) … 7 (Sun) */
  days: number[];
  time: string;
  /** null = to be announced */
  teacher: TeacherName | null;
  levelMin: string;
  /** Omitted = the level and everything above ("Intermediate+") */
  levelMax?: string;
  group?: 'junior' | 'senior';
}

export const CLUB_TEACHERS = ['Kirill', 'Stephen', 'Joseph', 'Arseniy', 'Leathea', 'Tully', 'Kareem', 'Haven'] as const;

/**
 * The club's weekly schedule (the owner's PDF of January 2027). A new installation starts
 * with it; afterwards it is edited in Admin → Schedule → Weekly templates, not here.
 * The PDF names no rooms, so none are set.
 */
export const CLUB_SCHEDULE: ScheduleRow[] = [
  // Adults
  { days: [1, 3, 5], time: '12:30', teacher: 'Kirill', levelMin: 'Elementary', levelMax: 'Pre-Intermediate' },
  { days: [1, 3, 5], time: '15:00', teacher: 'Stephen', levelMin: 'Elementary', levelMax: 'Pre-Intermediate' },
  { days: [1], time: '18:30', teacher: 'Kirill', levelMin: 'Pre-Intermediate' },
  { days: [3, 5], time: '18:30', teacher: 'Joseph', levelMin: 'Pre-Intermediate' },
  { days: [2, 4], time: '14:30', teacher: 'Arseniy', levelMin: 'Intermediate' },
  { days: [2, 4], time: '18:30', teacher: 'Arseniy', levelMin: 'Pre-Intermediate', levelMax: 'Pre-Intermediate' },
  { days: [2], time: '18:30', teacher: 'Joseph', levelMin: 'Intermediate' },
  { days: [4], time: '18:30', teacher: null, levelMin: 'Intermediate' },
  { days: [6], time: '12:30', teacher: null, levelMin: 'Pre-Intermediate' },
  { days: [6], time: '12:30', teacher: 'Leathea', levelMin: 'Pre-Intermediate' },
  { days: [6], time: '14:00', teacher: 'Joseph', levelMin: 'Intermediate' },
  { days: [6], time: '14:00', teacher: 'Leathea', levelMin: 'Intermediate' },
  { days: [6], time: '16:00', teacher: 'Joseph', levelMin: 'Upper-Intermediate' },
  { days: [7], time: '14:00', teacher: null, levelMin: 'Upper-Intermediate' },
  // Teens and kids
  { days: [2, 4], time: '16:00', teacher: 'Tully', levelMin: 'Intermediate', group: 'senior' },
  { days: [6], time: '12:30', teacher: 'Kareem', levelMin: 'Pre-Intermediate', group: 'junior' },
  { days: [6], time: '14:00', teacher: 'Kareem', levelMin: 'Intermediate', group: 'senior' },
  { days: [6], time: '15:30', teacher: 'Kareem', levelMin: 'Intermediate', group: 'senior' },
  { days: [7], time: '12:30', teacher: 'Haven', levelMin: 'Pre-Intermediate', group: 'junior' },
];

/** Creates the club's teachers and weekly templates on an empty installation. Returns teacher ids by name. */
export async function createClubSchedule(prisma: PrismaClient, base: Baseline, validFrom: string): Promise<Record<TeacherName, string>> {
  const teachers = {} as Record<TeacherName, string>;
  for (const [sortOrder, firstName] of CLUB_TEACHERS.entries()) {
    teachers[firstName] = (await prisma.teacher.create({ data: { firstName, sortOrder } })).id;
  }
  await prisma.sessionTemplate.createMany({
    data: CLUB_SCHEDULE.map((row) => ({
      programId: base.programId,
      locationId: base.locationId,
      teacherId: row.teacher ? teachers[row.teacher] : null,
      groupTypeId: base.groupTypes[row.group === 'junior' ? 'kids' : row.group === 'senior' ? 'teens' : 'speaking'],
      title: row.group === 'junior' ? 'Teens / Kids: Junior' : row.group === 'senior' ? 'Teens / Kids: Senior' : null,
      levelMinId: base.levels[row.levelMin],
      levelMaxId: row.levelMax ? base.levels[row.levelMax] : null,
      daysOfWeek: row.days,
      startTime: row.time,
      durationMinutes: 90,
      capacity: 7,
      validFrom: new Date(`${validFrom}T00:00:00.000Z`),
    })),
  });
  return teachers;
}
