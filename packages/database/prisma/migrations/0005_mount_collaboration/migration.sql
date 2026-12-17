-- AlterTable
ALTER TABLE "Notification" ADD COLUMN     "actor" TEXT,
ADD COLUMN     "note" TEXT;

-- AlterTable
ALTER TABLE "ShareLink" ADD COLUMN     "created" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "creator" TEXT;

-- AlterTable
ALTER TABLE "Mount" ADD COLUMN     "links" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "Transfer" (
    "id" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "sources" TEXT[],
    "destination" TEXT,
    "conflict" TEXT NOT NULL DEFAULT 'keep',
    "state" TEXT NOT NULL DEFAULT 'planning',
    "files" INTEGER NOT NULL DEFAULT 0,
    "folders" INTEGER NOT NULL DEFAULT 0,
    "bytes" BIGINT NOT NULL DEFAULT 0,
    "doneFiles" INTEGER NOT NULL DEFAULT 0,
    "doneBytes" BIGINT NOT NULL DEFAULT 0,
    "skipped" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "created" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Transfer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TransferEntry" (
    "transfer" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "parent" INTEGER,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "item" TEXT,
    "mount" TEXT,
    "path" TEXT,
    "device" TEXT,
    "inode" TEXT,
    "size" BIGINT NOT NULL DEFAULT 0,
    "expanded" BOOLEAN NOT NULL DEFAULT false,
    "state" TEXT NOT NULL DEFAULT 'pending',
    "result" TEXT,
    "staging" TEXT,

    CONSTRAINT "TransferEntry_pkey" PRIMARY KEY ("transfer","seq")
);

-- CreateIndex
CREATE INDEX "Transfer_actor_created_idx" ON "Transfer"("actor", "created");

-- CreateIndex
CREATE INDEX "TransferEntry_transfer_state_seq_idx" ON "TransferEntry"("transfer", "state", "seq");

-- CreateIndex
CREATE INDEX "Change_item_id_idx" ON "Change"("item", "id");

-- AddForeignKey
ALTER TABLE "TransferEntry" ADD CONSTRAINT "TransferEntry_transfer_fkey" FOREIGN KEY ("transfer") REFERENCES "Transfer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

