-- Mounted folder items are owned by "mount:<id>", not a user, so the owner foreign key from
-- 0001_initial made every mount registration fail. The Prisma schema never declared it.
ALTER TABLE "Item" DROP CONSTRAINT IF EXISTS "Item_owner_fkey";
