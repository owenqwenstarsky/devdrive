-- Editor overhaul: additive only. Existing rows keep their meaning.

-- Live editing is opt-in per file.
ALTER TABLE "Item" ADD COLUMN "live" BOOLEAN NOT NULL DEFAULT false;

-- Separate comment capability. Existing grants keep their numeric level.
ALTER TABLE "Grant" ADD COLUMN "comment" BOOLEAN NOT NULL DEFAULT false;

-- Named versions, format version and idempotent saves.
ALTER TABLE "Revision" ADD COLUMN "label" TEXT;
ALTER TABLE "Revision" ADD COLUMN "format" INTEGER;
ALTER TABLE "Revision" ADD COLUMN "request" TEXT;
CREATE UNIQUE INDEX "Revision_item_request_key" ON "Revision"("item", "request");

-- Drafts gain session identity, an edit sequence and base metadata.
-- Existing rows are preserved as the "legacy" session.
ALTER TABLE "Draft" ADD COLUMN "session" TEXT NOT NULL DEFAULT 'legacy';
ALTER TABLE "Draft" ADD COLUMN "sequence" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Draft" ADD COLUMN "format" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Draft" ADD COLUMN "device" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Draft" ADD COLUMN "created" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "Draft" DROP CONSTRAINT "Draft_pkey";
ALTER TABLE "Draft" ADD CONSTRAINT "Draft_pkey" PRIMARY KEY ("item", "user", "session");

-- Threaded comments with versioned anchors. Legacy quote-only comments have no target (unplaced).
ALTER TABLE "Comment" ADD COLUMN "thread" TEXT;
ALTER TABLE "Comment" ADD COLUMN "authorId" TEXT;
ALTER TABLE "Comment" ADD COLUMN "updated" TIMESTAMP(3);
ALTER TABLE "Comment" ADD COLUMN "resolved" TIMESTAMP(3);
ALTER TABLE "Comment" ADD COLUMN "resolvedBy" TEXT;
ALTER TABLE "Comment" ADD COLUMN "assignee" TEXT;
ALTER TABLE "Comment" ADD COLUMN "mentions" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "Comment" ADD COLUMN "target" JSONB;
ALTER TABLE "Comment" ADD COLUMN "base" INTEGER;
ALTER TABLE "Comment" ADD COLUMN "deleted" TIMESTAMP(3);
CREATE INDEX "Comment_item_created_idx" ON "Comment"("item", "created");
CREATE INDEX "Comment_thread_idx" ON "Comment"("thread");

-- Live editing rooms and their recoverable update tails.
CREATE TABLE "EditorRoom" (
    "item" TEXT NOT NULL,
    "generation" INTEGER NOT NULL DEFAULT 1,
    "seq" INTEGER NOT NULL DEFAULT 0,
    "base" INTEGER NOT NULL,
    "snapshot" TEXT NOT NULL,
    "snapshotSeq" INTEGER NOT NULL DEFAULT 0,
    "checkpoint" INTEGER NOT NULL DEFAULT 0,
    "updated" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "EditorRoom_pkey" PRIMARY KEY ("item"),
    CONSTRAINT "EditorRoom_item_fkey" FOREIGN KEY ("item") REFERENCES "Item"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE TABLE "EditorUpdate" (
    "item" TEXT NOT NULL,
    "generation" INTEGER NOT NULL,
    "seq" INTEGER NOT NULL,
    "user" TEXT NOT NULL,
    "client" TEXT NOT NULL,
    "clientSeq" INTEGER NOT NULL,
    "ops" TEXT NOT NULL,
    "created" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EditorUpdate_pkey" PRIMARY KEY ("item", "generation", "seq"),
    CONSTRAINT "EditorUpdate_item_fkey" FOREIGN KEY ("item") REFERENCES "Item"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "EditorUpdate_item_generation_client_clientSeq_key" ON "EditorUpdate"("item", "generation", "client", "clientSeq");

-- Notifications and preferences.
CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "user" TEXT NOT NULL,
    "item" TEXT NOT NULL,
    "comment" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "created" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "read" TIMESTAMP(3),
    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "Notification_user_read_idx" ON "Notification"("user", "read");
CREATE TABLE "Preference" (
    "user" TEXT NOT NULL,
    "notify" TEXT NOT NULL DEFAULT 'mentions',
    CONSTRAINT "Preference_pkey" PRIMARY KEY ("user")
);
