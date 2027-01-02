'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DateTime } from 'luxon';
import { useState } from 'react';
import { EmptyState, InlineAlert, Skeleton } from '@/components/ui/feedback';
import { Checkbox, Field, Input, Select } from '@/components/ui/inputs';
import { ConfirmDialog } from '@/components/ui/overlay';
import { toast, toastError } from '@/components/ui/toast';
import { api, call, errorMessage } from '@/lib/api/client';
import type { S } from '@/lib/api/types';
import { clubNow, CLUB_TZ } from '@/lib/format';
import { useT } from '@/lib/i18n';
import { scheduleMessages } from '@/lib/i18n/messages/admin/schedule';

const CAUSES = ['SNOW', 'RAIN', 'TRAFFIC'] as const;
const MINUTES = [120, 60, 30, 0] as const;

/**
 * Snowfall, traffic: lets clients cancel for free until shortly before the start.
 * Opened from one session, or from the schedule for several sessions of a day.
 */
export function OpenCancellationDialog({ open, onOpenChange, sessionId, date }: { open: boolean; onOpenChange: (o: boolean) => void; sessionId?: string; date?: string }) {
  const tr = useT(scheduleMessages);
  const qc = useQueryClient();
  const [day, setDay] = useState(date ?? clubNow().toISODate()!);
  const [minutes, setMinutes] = useState<number>(60);
  const [cause, setCause] = useState<(typeof CAUSES)[number] | 'OWN' | ''>('');
  const [reason, setReason] = useState('');
  const [notify, setNotify] = useState(true);
  /** Changes to the starting choice: every session in the club is ticked, online ones are not. */
  const [picked, setPicked] = useState<Record<string, boolean>>({});

  const from = DateTime.fromISO(day, { zone: CLUB_TZ }).startOf('day');
  const query = useQuery({
    queryKey: ['admin', 'sessions', 'open-cancellation', day],
    queryFn: () => call(api.GET('/api/admin/sessions', { params: { query: { from: from.toUTC().toISO()!, to: from.endOf('day').toUTC().toISO()! } } })),
    enabled: open && !sessionId && from.isValid,
  });
  const sessions = (query.data ?? []).filter((s) => s.status !== 'CANCELLED');
  const tooLate = (s: S<'SessionAdminDto'>) => new Date(s.startsAt).getTime() - minutes * 60_000 <= Date.now();
  const isPicked = (s: S<'SessionAdminDto'>) => !tooLate(s) && (picked[s.id] ?? s.format !== 'ONLINE');
  const ids = sessionId ? [sessionId] : sessions.filter(isPicked).map((s) => s.id);

  const run = useMutation({
    mutationFn: () =>
      call(
        api.POST('/api/admin/sessions/open-cancellation', {
          body: {
            sessionIds: ids,
            minutesBefore: minutes,
            cause: cause && cause !== 'OWN' ? cause : undefined,
            reason: cause === 'OWN' ? reason.trim() : undefined,
            notifyClients: notify,
          },
        }),
      ),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: ['admin'] });
      toast.success(tr.cancellationOpened(r.opened.length, r.clientsNotified));
      onOpenChange(false);
    },
    onError: toastError,
  });

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={sessionId ? tr.openCancellationTitle : tr.openCancellationDayTitle}
      description={tr.openCancellationText}
      confirmLabel={tr.openCancellation}
      cancelLabel={tr.notNow}
      loading={run.isPending}
      disabled={!ids.length || (cause === 'OWN' && !reason.trim())}
      onConfirm={() => run.mutate()}
    >
      <div className="space-y-4">
        {!sessionId && (
          <>
            <Field label={tr.date} htmlFor="oc-date">
              <Input id="oc-date" type="date" value={day} onChange={(e) => setDay(e.target.value)} />
            </Field>
            {query.error ? (
              <InlineAlert tone="danger">{errorMessage(query.error)}</InlineAlert>
            ) : query.isLoading ? (
              <Skeleton className="h-24 w-full rounded-2xl" />
            ) : sessions.length === 0 ? (
              <EmptyState title={tr.noSessionsThisDay} />
            ) : (
              <div className="max-h-56 space-y-3 overflow-y-auto rounded-2xl border border-line p-3">
                {sessions.map((s) => (
                  <Checkbox
                    key={s.id}
                    checked={isPicked(s)}
                    disabled={tooLate(s)}
                    onChange={(v) => setPicked((p) => ({ ...p, [s.id]: v }))}
                    label={`${s.startTime} ${s.title}`}
                    description={[s.teacher?.name ?? tr.noTeacher, tr.bookedOf(s.booked, s.capacity), s.format === 'ONLINE' ? tr.online : null, tooLate(s) ? tr.tooLateToOpen : null].filter(Boolean).join(' · ')}
                  />
                ))}
              </div>
            )}
          </>
        )}
        <Field label={tr.canCancelUntil} htmlFor="oc-minutes">
          <Select id="oc-minutes" value={String(minutes)} onChange={(e) => setMinutes(Number(e.target.value))}>
            {MINUTES.map((m) => (
              <option key={m} value={m}>
                {tr.beforeStart[m]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={tr.openReason} htmlFor="oc-cause">
          <Select id="oc-cause" value={cause} onChange={(e) => setCause(e.target.value as typeof cause)}>
            <option value="">{tr.openNoReason}</option>
            {CAUSES.map((c) => (
              <option key={c} value={c}>
                {tr.openCauses[c]}
              </option>
            ))}
            <option value="OWN">{tr.openOwnReason}</option>
          </Select>
        </Field>
        {cause === 'OWN' && <Input aria-label={tr.openReason} placeholder={tr.openOwnReasonHint} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />}
        <Checkbox checked={notify} onChange={setNotify} label={tr.askIfComing} description={tr.askIfComingHint} />
      </div>
    </ConfirmDialog>
  );
}
