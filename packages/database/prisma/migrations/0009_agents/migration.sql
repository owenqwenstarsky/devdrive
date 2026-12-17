-- AlterTable
ALTER TABLE "Instance" ADD COLUMN     "agents" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "Change" ADD COLUMN     "via" TEXT;

-- AlterTable
ALTER TABLE "Transfer" ADD COLUMN     "via" TEXT;

-- AlterTable
ALTER TABLE "SiteVersion" ADD COLUMN     "via" TEXT;
