'use client';

import { useMutation } from '@tanstack/react-query';
import { CircleCheck, CircleHelp } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InlineAlert } from '@/components/ui/feedback';
import { toast, toastError } from '@/components/ui/toast';
import { api, call } from '@/lib/api/client';
import type { Booking } from '@/lib/api/types';
import { fmt } from '@/lib/format';
import { useT } from '@/lib/i18n';
import { sessionMessages } from '@/lib/i18n/messages/sessions';
import { useRefreshClientData } from './session-actions';

/**
 * "Are you coming?" with one button; after the answer, a short note that it was received.
 * When the club opened cancellation (snowfall, traffic), "I'm not coming" is offered next to it.
 */
export function ConfirmAttendance({ booking, onCancel }: { booking: Booking; onCancel: () => void }) {
  const t = useT(sessionMessages);
  const refresh = useRefreshClientData();
  const confirm = useMutation({
    mutationFn: () => call(api.POST('/api/bookings/{id}/confirm', { params: { path: { id: booking.id } } })),
    onSuccess: async () => {
      await refresh();
      toast.success(t.thanksConfirmed);
    },
    onError: toastError,
  });
  const c = booking.confirmation;
  const openUntil = booking.cancellation?.canCancel && !booking.cancellation.isLate ? booking.session.cancellationOpenUntil : null;
  if (c?.confirmedAt) {
    return (
      <InlineAlert tone="success" icon={<CircleCheck className="h-5 w-5" />}>
        {t.confirmedComing}
      </InlineAlert>
    );
  }
  if (!c?.canConfirm) return null;
  return (
    <InlineAlert tone="brand" icon={<CircleHelp className="h-5 w-5" />} title={t.areYouComing}>
      <p>
        {openUntil ? t.comingOrCancel(fmt.time(openUntil)) : t.areYouComingText}
        {openUntil && booking.cancellation?.visitWillBeReturned && ` ${t.visitComesBack}`}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button loading={confirm.isPending} onClick={() => confirm.mutate()}>
          {t.yesComing}
        </Button>
        {openUntil && (
          <Button variant="outline" onClick={onCancel}>
            {t.notComing}
          </Button>
        )}
      </div>
    </InlineAlert>
  );
}
