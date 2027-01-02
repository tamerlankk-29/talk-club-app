import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ClockService } from '../common/clock/clock.service';
import { localDate } from '../common/utils/time';
import { SessionsService } from '../modules/sessions/sessions.service';
import { ensureBaseline } from './baseline';
import { createClubSchedule } from './club-schedule';

/**
 * On the very first start of a new installation (no program yet), creates the
 * reference data the club needs to operate: the Talk Club program, the
 * Zheltoksan 118 location with offices 314–316, levels, group types, plans,
 * payment methods, lead sources, legal templates and notification templates,
 * then the club's teachers and weekly schedule.
 * Later starts do nothing, so admins' edits and deletions are never undone.
 */
@Injectable()
export class BaselineBootstrap implements OnApplicationBootstrap {
  private readonly logger = new Logger('Baseline');

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
    private readonly sessions: SessionsService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    // Tests build their own fixtures.
    if (process.env.NODE_ENV === 'test') return;
    if ((await this.prisma.program.count()) > 0) return;
    await this.createStartingData();
    this.logger.log('First start: reference data created (location, rooms, levels, plans, payment methods, templates, legal texts, teachers, weekly schedule).');
  }

  async createStartingData(): Promise<void> {
    const base = await ensureBaseline(this.prisma);
    await createClubSchedule(this.prisma, base, localDate(this.clock.now(), 'Asia/Almaty'));
    await this.sessions.generateAll();
  }
}
