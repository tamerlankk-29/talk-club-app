-- Attendance confirmation ("I'm coming") and numbers of memberships imported from another system.
ALTER TABLE "bookings" ADD COLUMN "confirmed_at" TIMESTAMPTZ(3),
ADD COLUMN "confirmed_by_id" UUID,
ADD COLUMN "confirmation_source" "ActorSource";

ALTER TABLE "memberships" ADD COLUMN "external_ref" TEXT;

CREATE UNIQUE INDEX "memberships_external_ref_key" ON "memberships"("external_ref");

-- The day-before reminder now asks to confirm. Only the untouched starting text is replaced.
UPDATE "notification_templates"
SET "body" = 'Your Talk Club session starts {{dayWord}} at {{time}}. {{confirmNote}}'
WHERE "key" = 'session.reminder_day' AND "body" = 'Your Talk Club session starts {{dayWord}} at {{time}}.';
