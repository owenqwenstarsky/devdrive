-- Files sites: a version can hold a folder of files, such as a built Next.js app, instead of one
-- document. Only adds columns with defaults and new tables, so it's safe on a live install.

-- AlterTable
ALTER TABLE "SiteVersion" ADD COLUMN "files" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "message" TEXT NOT NULL DEFAULT '';

-- CreateTable
CREATE TABLE "SiteFile" (
    "site" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "path" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "size" INTEGER NOT NULL,

    CONSTRAINT "SiteFile_pkey" PRIMARY KEY ("site","version","path")
);

-- CreateTable
CREATE TABLE "SiteBlob" (
    "site" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "size" BIGINT NOT NULL,
    "data" BYTEA NOT NULL,
    "seen" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SiteBlob_pkey" PRIMARY KEY ("site","digest")
);

-- CreateIndex
CREATE INDEX "SiteFile_site_digest_idx" ON "SiteFile"("site", "digest");

-- AddForeignKey
ALTER TABLE "SiteFile" ADD CONSTRAINT "SiteFile_site_version_fkey" FOREIGN KEY ("site", "version") REFERENCES "SiteVersion"("site", "number") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SiteBlob" ADD CONSTRAINT "SiteBlob_site_fkey" FOREIGN KEY ("site") REFERENCES "Site"("id") ON DELETE CASCADE ON UPDATE CASCADE;
