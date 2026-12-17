-- AlterTable
ALTER TABLE "Mount" ADD COLUMN     "sync" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "MountedEntry" ADD COLUMN     "digest" TEXT,
ADD COLUMN     "hashed" INTEGER,
ADD COLUMN     "repo" TEXT;

-- CreateIndex
CREATE INDEX "MountedEntry_mount_repo_idx" ON "MountedEntry"("mount", "repo");

