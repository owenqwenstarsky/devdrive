-- Merge queue entries can be closed without merging, and record when they were queued.
-- Both columns are nullable, so this is safe on a live install. Entries queued before this
-- migration keep a null "created" instead of pretending they were queued now.
ALTER TABLE "QueueEntry" ADD COLUMN "closed" TIMESTAMP(3);
ALTER TABLE "QueueEntry" ADD COLUMN "created" TIMESTAMP(3);
ALTER TABLE "QueueEntry" ALTER COLUMN "created" SET DEFAULT CURRENT_TIMESTAMP;
