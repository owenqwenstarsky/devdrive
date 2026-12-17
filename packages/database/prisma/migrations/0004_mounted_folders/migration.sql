-- AlterTable
ALTER TABLE "Item" ADD COLUMN     "mount" TEXT;

-- AlterTable
ALTER TABLE "Change" ADD COLUMN     "mount" TEXT;

-- CreateTable
CREATE TABLE "Mount" (
    "id" TEXT NOT NULL,
    "root" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "item" TEXT NOT NULL,
    "writable" BOOLEAN NOT NULL DEFAULT false,
    "hidden" BOOLEAN NOT NULL DEFAULT false,
    "watch" BOOLEAN NOT NULL DEFAULT true,
    "retention" INTEGER NOT NULL DEFAULT 30,
    "disabled" BOOLEAN NOT NULL DEFAULT false,
    "device" TEXT NOT NULL,
    "inode" TEXT NOT NULL,
    "available" BOOLEAN NOT NULL DEFAULT true,
    "error" TEXT,
    "seen" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "checked" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "retries" INTEGER NOT NULL DEFAULT 0,
    "scanned" TIMESTAMP(3),
    "trashBytes" BIGINT NOT NULL DEFAULT 0,
    "creator" TEXT NOT NULL,
    "created" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Mount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MountGrant" (
    "mount" TEXT NOT NULL,
    "user" TEXT NOT NULL,
    "edit" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "MountGrant_pkey" PRIMARY KEY ("mount","user")
);

-- CreateTable
CREATE TABLE "MountedEntry" (
    "item" TEXT NOT NULL,
    "mount" TEXT NOT NULL,
    "dir" BOOLEAN NOT NULL,
    "device" TEXT NOT NULL,
    "inode" TEXT NOT NULL,
    "mtime" TIMESTAMP(3) NOT NULL,
    "size" BIGINT NOT NULL DEFAULT 0,
    "mode" INTEGER NOT NULL DEFAULT 0,
    "scanned" TIMESTAMP(3),
    "missing" TIMESTAMP(3),

    CONSTRAINT "MountedEntry_pkey" PRIMARY KEY ("item")
);

-- CreateTable
CREATE TABLE "MountTrashEntry" (
    "id" TEXT NOT NULL,
    "mount" TEXT NOT NULL,
    "item" TEXT NOT NULL,
    "parent" TEXT,
    "path" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "size" BIGINT NOT NULL DEFAULT 0,
    "actor" TEXT NOT NULL,
    "deleted" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MountTrashEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MountScan" (
    "id" TEXT NOT NULL,
    "mount" TEXT NOT NULL,
    "started" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished" TIMESTAMP(3),
    "directories" INTEGER NOT NULL DEFAULT 0,
    "entries" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,

    CONSTRAINT "MountScan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MountOperation" (
    "id" TEXT NOT NULL,
    "mount" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "item" TEXT,
    "source" TEXT,
    "target" TEXT,
    "actor" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'pending',
    "error" TEXT,
    "created" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MountOperation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Mount_item_key" ON "Mount"("item");

-- CreateIndex
CREATE UNIQUE INDEX "Mount_root_path_key" ON "Mount"("root", "path");

-- CreateIndex
CREATE INDEX "MountGrant_user_idx" ON "MountGrant"("user");

-- CreateIndex
CREATE INDEX "MountedEntry_mount_device_inode_idx" ON "MountedEntry"("mount", "device", "inode");

-- CreateIndex
CREATE INDEX "MountedEntry_mount_dir_scanned_idx" ON "MountedEntry"("mount", "dir", "scanned");

-- CreateIndex
CREATE INDEX "MountedEntry_mount_missing_idx" ON "MountedEntry"("mount", "missing");

-- CreateIndex
CREATE UNIQUE INDEX "MountTrashEntry_item_key" ON "MountTrashEntry"("item");

-- CreateIndex
CREATE INDEX "MountTrashEntry_mount_expires_idx" ON "MountTrashEntry"("mount", "expires");

-- CreateIndex
CREATE INDEX "MountScan_mount_finished_idx" ON "MountScan"("mount", "finished");

-- CreateIndex
CREATE INDEX "MountOperation_mount_state_idx" ON "MountOperation"("mount", "state");

-- CreateIndex
CREATE INDEX "MountOperation_item_state_idx" ON "MountOperation"("item", "state");

-- CreateIndex
CREATE INDEX "Item_mount_parent_idx" ON "Item"("mount", "parent");

-- AddForeignKey
ALTER TABLE "MountGrant" ADD CONSTRAINT "MountGrant_mount_fkey" FOREIGN KEY ("mount") REFERENCES "Mount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

