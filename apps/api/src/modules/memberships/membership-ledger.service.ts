import { Injectable } from '@nestjs/common';
import type { MembershipTransaction, MembershipTxType } from '@prisma/client';
import { DomainError } from '../../common/errors/domain-error';
import { ErrorCode } from '../../common/errors/error-codes';
import { computeMembershipExpiry, hasStarted, NOT_STARTED_EXPIRY } from '../../domain/membership-rules';
import { lockRows, Tx } from '../../prisma/prisma.service';

export interface LedgerEntryInput {
  membershipId: string;
  type: MembershipTxType;
  delta: number;
  bookingId?: string | null;
  reason?: string | null;
  createdById?: string | null;
  expiresAtBefore?: Date | null;
  expiresAtAfter?: Date | null;
  /** Error to raise if the balance would go negative (defaults to MEMBERSHIP_BALANCE_NEGATIVE). */
  insufficientError?: ErrorCode;
}

/**
 * The only writer of visit balances. Each call locks the membership row, appends
 * an immutable ledger entry with the running balance, and updates the cached
 * `visits_remaining` in the same transaction. A CHECK constraint guarantees the
 * balance can never go below zero even if this code were bypassed.
 */
@Injectable()
export class MembershipLedgerService {
  async post(tx: Tx, entry: LedgerEntryInput): Promise<MembershipTransaction> {
    await lockRows(tx, 'memberships', [entry.membershipId]);
    const membership = await tx.membership.findUniqueOrThrow({
      where: { id: entry.membershipId },
      select: { visitsRemaining: true },
    });
    const balance = membership.visitsRemaining + entry.delta;
    if (balance < 0) throw new DomainError(entry.insufficientError ?? 'MEMBERSHIP_BALANCE_NEGATIVE');
    if (entry.delta !== 0) {
      await tx.membership.update({ where: { id: entry.membershipId }, data: { visitsRemaining: balance } });
    }
    const row = await tx.membershipTransaction.create({
      data: {
        membershipId: entry.membershipId,
        type: entry.type,
        delta: entry.delta,
        balanceAfter: balance,
        bookingId: entry.bookingId ?? null,
        reason: entry.reason ?? null,
        createdById: entry.createdById ?? null,
        expiresAtBefore: entry.expiresAtBefore ?? null,
        expiresAtAfter: entry.expiresAtAfter ?? null,
      },
    });
    if (entry.bookingId) await this.syncValidity(tx, entry.membershipId);
    return row;
  }

  /**
   * Counts the validity from the earliest session that used a visit: attended, missed, cancelled too
   * late or still ahead. A booking cancelled in time gives the visit back, so it does not count, and
   * without any other session the membership is "not started" again. Fixed expiry dates stay as they are.
   */
  async syncValidity(tx: Tx, membershipId: string): Promise<void> {
    await lockRows(tx, 'memberships', [membershipId]);
    const m = await tx.membership.findUniqueOrThrow({ where: { id: membershipId } });
    if (m.status !== 'ACTIVE' || m.validityDays === null) return;
    const first = await tx.booking.findFirst({
      where: { membershipId, visitDeducted: true, visitReturned: false },
      orderBy: { session: { startsAt: 'asc' } },
      select: { session: { select: { startsAt: true, location: { select: { timezone: true } } } } },
    });
    const firstSessionAt = first?.session.startsAt ?? null;
    if (firstSessionAt?.getTime() === m.firstSessionAt?.getTime()) return;
    const expiresAt = first ? computeMembershipExpiry(first.session.startsAt, m.validityDays, first.session.location.timezone) : NOT_STARTED_EXPIRY;
    // Days added by staff stay visible as the difference between the two dates.
    const extendedBy = first && hasStarted(m) ? m.expiresAt.getTime() - m.originalExpiresAt.getTime() : 0;
    await tx.membership.update({
      where: { id: membershipId },
      data: { firstSessionAt, expiresAt, originalExpiresAt: new Date(expiresAt.getTime() - extendedBy) },
    });
  }

  /** Recomputes the balance from the ledger (used by consistency checks and tests). */
  async ledgerBalance(tx: Tx, membershipId: string): Promise<number> {
    const agg = await tx.membershipTransaction.aggregate({ where: { membershipId }, _sum: { delta: true } });
    return agg._sum.delta ?? 0;
  }
}

/** Ledger types that count as credits (visits granted) rather than usage. */
export const CREDIT_TYPES: MembershipTxType[] = ['PURCHASE', 'GRANT', 'ADMIN_ADJUSTMENT'];
/** Ledger types that represent visit usage (booking) and its reversals. */
export const USAGE_TYPES: MembershipTxType[] = ['BOOKING', 'CANCELLATION_REFUND', 'SESSION_CANCELLED_REFUND', 'ADMIN_RETURN'];
