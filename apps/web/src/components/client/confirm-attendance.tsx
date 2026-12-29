'use client';

import { useMutation } from '@tanstack/react-query';
import { CircleCheck, CircleHelp } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InlineAlert } from '@/components/ui/feedback';
import { toast, toastError } from '@/components/ui/toast';
import { api, call } from '@/lib/api/client';
import type { Booking } from '@/lib/api/types';
import { useT } from '@/lib/i18n';
import { sessionMessages } from '@/lib/i18n/messages/sessions';
import { useRefreshClientData } from './session-actions';

/** "Are you coming?" with one button; after the answer, a short note that it was received. */
export function ConfirmAttendance({ booking }: { booking: Booking }) {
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
      <p>{t.areYouComingText}</p>
      <Button className="mt-3" loading={confirm.isPending} onClick={() => confirm.mutate()}>
        {t.yesComing}
      </Button>
    </InlineAlert>
  );
}
