-- AlterTable
ALTER TABLE "Instance" ADD COLUMN     "sites" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "Site" (
    "id" TEXT NOT NULL,
    "owner" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "draft" TEXT NOT NULL DEFAULT '',
    "draftBytes" INTEGER NOT NULL DEFAULT 0,
    "digest" TEXT NOT NULL DEFAULT '',
    "live" INTEGER,
    "created" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "edited" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Site_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SiteVersion" (
    "site" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "format" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "html" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "digest" TEXT NOT NULL,
    "author" TEXT NOT NULL,
    "created" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SiteVersion_pkey" PRIMARY KEY ("site","number")
);

-- CreateIndex
CREATE INDEX "Site_owner_idx" ON "Site"("owner");

-- CreateIndex
CREATE UNIQUE INDEX "Site_owner_slug_key" ON "Site"("owner", "slug");

-- AddForeignKey
ALTER TABLE "SiteVersion" ADD CONSTRAINT "SiteVersion_site_fkey" FOREIGN KEY ("site") REFERENCES "Site"("id") ON DELETE CASCADE ON UPDATE CASCADE;
