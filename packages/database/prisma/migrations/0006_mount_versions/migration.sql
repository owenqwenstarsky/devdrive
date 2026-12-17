-- AlterTable
ALTER TABLE "Revision" ADD COLUMN     "mount" TEXT,
ADD COLUMN     "path" TEXT;

-- AlterTable
ALTER TABLE "Mount" ADD COLUMN     "versionBytes" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "versionCount" INTEGER NOT NULL DEFAULT 30,
ADD COLUMN     "versionDays" INTEGER NOT NULL DEFAULT 30,
ADD COLUMN     "versionShare" INTEGER NOT NULL DEFAULT 10,
ADD COLUMN     "versions" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "MountOperation" ADD COLUMN     "version" TEXT;

-- CreateIndex
CREATE INDEX "Revision_mount_created_idx" ON "Revision"("mount", "created");

