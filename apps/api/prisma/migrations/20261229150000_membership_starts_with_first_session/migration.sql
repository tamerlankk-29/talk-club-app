-- The validity of a membership is counted from its first session. Existing memberships keep their dates.
ALTER TABLE "memberships" ADD COLUMN "validity_days" INTEGER,
ADD COLUMN "first_session_at" TIMESTAMPTZ(3);

ALTER TABLE "memberships" ADD CONSTRAINT "memberships_validity_days_chk" CHECK ("validity_days" > 0);

-- Only the untouched starting text is replaced.
UPDATE "notification_templates"
SET "body" = '{{visits}} visits, {{validity}}. Time to book your next session!'
WHERE "key" = 'membership.activated' AND "body" = '{{visits}} visits, valid until {{expiryDate}}. Time to book your next session!';
