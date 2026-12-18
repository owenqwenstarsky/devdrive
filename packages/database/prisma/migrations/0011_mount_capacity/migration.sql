-- Mounted folders need an administrator-set capacity, because the free space a filesystem reports
-- isn't always true (Docker Desktop on macOS, for example). Existing mounts start without one and
-- stay read-only for everyone until an administrator sets it.
ALTER TABLE "Mount" ADD COLUMN "capacityBytes" BIGINT;
