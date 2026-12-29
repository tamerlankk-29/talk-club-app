import { ChevronRight, CircleCheck, CircleHelp, MapPin, Users, Video } from 'lucide-react';
import Link from 'next/link';
import { Badge, StatusBadge } from '@/components/ui/feedback';
import type { S } from '@/lib/api/types';
import { fmt } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useT } from '@/lib/i18n';
import { teacherMessages } from '@/lib/i18n/messages/teacher';

type TeacherSession = S<'TeacherSessionDto'>;

export function TeacherSessionCard({ s, showDate }: { s: TeacherSession; showDate?: boolean }) {
  const t = useT(teacherMessages);
  const now = Date.now();
  const live = new Date(s.startsAt).getTime() <= now && new Date(s.endsAt).getTime() > now;
  return (
    <Link href={`/teacher/sessions/${s.id}`} className="block">
      <article className={cn('flex items-center gap-4 rounded-3xl bg-white p-4 shadow-card ring-1 transition hover:ring-brand-200', live ? 'ring-2 ring-brand-500' : 'ring-line/70')}>
        <div className={cn('flex h-16 w-16 shrink-0 flex-col items-center justify-center rounded-2xl', live ? 'bg-brand-700 text-white' : 'bg-brand-50 text-brand-900')}>
          <span className="font-display text-lg font-semibold leading-none">{s.startTime}</span>
          <span className={cn('mt-1 text-[11px]', live ? 'text-white/75' : 'text-muted')}>{s.endTime}</span>
        </div>
        <div className="min-w-0 flex-1">
          {showDate && <p className="text-xs font-semibold uppercase text-brand-700">{fmt.weekdayDate(s.startsAt)}</p>}
          <div className="flex flex-wrap items-center gap-1.5">
            <p className="truncate font-semibold">{s.title}</p>
            {live && <Badge tone="brand">{t.now}</Badge>}
            {s.status === 'CANCELLED' && <StatusBadge status="CANCELLED" />}
          </div>
          <p className="truncate text-sm text-muted">
            {s.levelLabel} · {s.format === 'ONLINE' ? <Video className="inline h-3.5 w-3.5" /> : <MapPin className="inline h-3.5 w-3.5" />} {s.room?.name ?? (s.format === 'ONLINE' ? t.online : '—')}
          </p>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <span className="inline-flex items-center gap-1 font-semibold">
              <Users className="h-4 w-4 text-brand-600" /> {s.booked}/{s.capacity}
            </span>
            {s.confirmationEnabled && s.booked > 0 && new Date(s.startsAt).getTime() > now && (
              <>
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-success-700">
                  <CircleCheck className="h-3.5 w-3.5" /> {t.confirmedCount(s.confirmed)}
                </span>
                {s.notConfirmed > 0 && (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-warning-700">
                    <CircleHelp className="h-3.5 w-3.5" /> {t.notConfirmedCount(s.notConfirmed)}
                  </span>
                )}
              </>
            )}
            {s.unmarked > 0 && new Date(s.startsAt).getTime() <= now && <span className="text-xs font-semibold text-warning-700">{t.toMark(s.unmarked)}</span>}
            {s.attendanceFinalized && <span className="text-xs text-muted">{t.attendanceClosed}</span>}
          </p>
        </div>
        <ChevronRight className="h-5 w-5 text-subtle" />
      </article>
    </Link>
  );
}
