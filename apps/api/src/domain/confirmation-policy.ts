/**
 * Attendance confirmation (configurable in Settings → Booking & cancellation).
 * Confirmation opens N hours before the start; from then on the client is asked
 * "are you coming?". A booking the client makes after that moment counts as
 * confirmed right away — they have just said they are coming.
 * When staff open cancellation for a session, the question is asked at once.
 */
export interface ConfirmationPolicy {
  enabled: boolean;
  opensHoursBefore: number;
}

export interface ConfirmationState {
  /** When the client can start confirming. */
  opensAt: Date;
  /** The confirmation window is open now (it closes when the session starts). */
  isOpen: boolean;
}

export function confirmationState(sessionStartsAt: Date, policy: ConfirmationPolicy, now: Date, openMinutes?: number | null): ConfirmationState {
  const opensAt = new Date(sessionStartsAt.getTime() - policy.opensHoursBefore * 3_600_000);
  return { opensAt, isOpen: policy.enabled && (now >= opensAt || openMinutes != null) && now < sessionStartsAt };
}
