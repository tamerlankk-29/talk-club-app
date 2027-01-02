-- Staff can open free cancellation for one session (snowfall, traffic): clients may
-- cancel until this many minutes before the start. NULL = the usual deadline applies.
ALTER TABLE "sessions" ADD COLUMN "cancel_open_minutes" INTEGER;
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_cancel_open_minutes_chk" CHECK ("cancel_open_minutes" >= 0);
