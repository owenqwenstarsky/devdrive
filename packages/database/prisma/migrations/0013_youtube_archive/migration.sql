-- YouTube archive (docs/youtube-archive-plan.md). New tables and one new Instance column with a
-- default, so this is additive and safe to apply to a live install. No existing rows change.
-- AlterTable
ALTER TABLE "Instance" ADD COLUMN     "youtube" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "YoutubeConfig" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "concurrency" INTEGER NOT NULL DEFAULT 2,
    "pauseMin" INTEGER NOT NULL DEFAULT 5,
    "pauseMax" INTEGER NOT NULL DEFAULT 20,
    "requestPause" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "rateLimit" TEXT,
    "maxBytes" BIGINT NOT NULL DEFAULT 21474836480,
    "maxSeconds" INTEGER NOT NULL DEFAULT 43200,
    "dailyLimit" INTEGER NOT NULL DEFAULT 0,
    "autoUpdate" BOOLEAN NOT NULL DEFAULT true,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "pausedUntil" TIMESTAMP(3),
    "pauseReason" TEXT,
    "backoffLevel" INTEGER NOT NULL DEFAULT 0,
    "cookies" TEXT,
    "cookiesAt" TIMESTAMP(3),
    "cookieCount" INTEGER NOT NULL DEFAULT 0,
    "toolVersion" TEXT,
    "toolChecked" TIMESTAMP(3),
    "toolError" TEXT,
    "ffmpegVersion" TEXT,
    "runtime" TEXT,

    CONSTRAINT "YoutubeConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "YoutubeAsset" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "created" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "YoutubeAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "YoutubeChannel" (
    "id" TEXT NOT NULL,
    "handle" TEXT,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "subscribers" BIGINT,
    "avatar" TEXT,
    "banner" TEXT,
    "refreshed" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "YoutubeChannel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "YoutubeVideo" (
    "id" TEXT NOT NULL,
    "channel" TEXT,
    "channelName" TEXT NOT NULL DEFAULT '',
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "published" TIMESTAMP(3),
    "approximate" BOOLEAN NOT NULL DEFAULT true,
    "duration" INTEGER,
    "kind" TEXT NOT NULL DEFAULT 'video',
    "liveStatus" TEXT,
    "views" BIGINT,
    "likes" BIGINT,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "chapters" JSONB,
    "sponsor" JSONB,
    "thumbSmall" TEXT,
    "thumb" TEXT,
    "info" TEXT,
    "comments" TEXT,
    "availability" TEXT NOT NULL DEFAULT 'public',
    "goneSince" TIMESTAMP(3),
    "checked" TIMESTAMP(3),
    "created" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "YoutubeVideo_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "YoutubeSubtitle" (
    "video" TEXT NOT NULL,
    "lang" TEXT NOT NULL,
    "auto" BOOLEAN NOT NULL,
    "name" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "clean" TEXT NOT NULL,

    CONSTRAINT "YoutubeSubtitle_pkey" PRIMARY KEY ("video","lang","auto")
);

-- CreateTable
CREATE TABLE "YoutubePlaylist" (
    "id" TEXT NOT NULL,
    "channel" TEXT,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "refreshed" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "YoutubePlaylist_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "YoutubePlaylistEntry" (
    "playlist" TEXT NOT NULL,
    "video" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "removed" TIMESTAMP(3),

    CONSTRAINT "YoutubePlaylistEntry_pkey" PRIMARY KEY ("playlist","video")
);

-- CreateTable
CREATE TABLE "YoutubeSource" (
    "id" TEXT NOT NULL,
    "owner" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "remote" TEXT,
    "input" TEXT NOT NULL,
    "title" TEXT NOT NULL DEFAULT '',
    "folder" TEXT,
    "tabs" TEXT[] DEFAULT ARRAY['videos', 'streams']::TEXT[],
    "backfill" TEXT NOT NULL DEFAULT 'none',
    "since" TIMESTAMP(3),
    "latest" INTEGER,
    "follow" BOOLEAN NOT NULL DEFAULT true,
    "preset" TEXT NOT NULL DEFAULT 'compatible',
    "height" INTEGER NOT NULL DEFAULT 1080,
    "subLangs" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "autoSubs" BOOLEAN NOT NULL DEFAULT true,
    "comments" BOOLEAN NOT NULL DEFAULT false,
    "sponsor" BOOLEAN NOT NULL DEFAULT false,
    "include" TEXT,
    "exclude" TEXT,
    "minSeconds" INTEGER,
    "maxSeconds" INTEGER,
    "keepLatest" INTEGER,
    "keepDays" INTEGER,
    "watchedDays" INTEGER,
    "interval" INTEGER NOT NULL DEFAULT 180,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "state" TEXT NOT NULL DEFAULT 'resolving',
    "error" TEXT,
    "count" INTEGER NOT NULL DEFAULT 0,
    "checked" TIMESTAMP(3),
    "fullChecked" TIMESTAMP(3),
    "due" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "YoutubeSource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "YoutubeCopy" (
    "id" TEXT NOT NULL,
    "owner" TEXT NOT NULL,
    "video" TEXT NOT NULL,
    "source" TEXT,
    "folder" TEXT,
    "item" TEXT,
    "mount" TEXT,
    "state" TEXT NOT NULL DEFAULT 'listed',
    "priority" INTEGER NOT NULL DEFAULT 0,
    "preset" TEXT NOT NULL DEFAULT 'compatible',
    "height" INTEGER NOT NULL DEFAULT 1080,
    "phase" TEXT,
    "progress" DOUBLE PRECISION,
    "speed" DOUBLE PRECISION,
    "eta" INTEGER,
    "bytes" BIGINT,
    "width" INTEGER,
    "heightPx" INTEGER,
    "vcodec" TEXT,
    "acodec" TEXT,
    "error" TEXT,
    "reason" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "due" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lease" TEXT,
    "queued" TIMESTAMP(3),
    "finished" TIMESTAMP(3),
    "created" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "YoutubeCopy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "YoutubeProgress" (
    "user" TEXT NOT NULL,
    "video" TEXT NOT NULL,
    "position" DOUBLE PRECISION NOT NULL,
    "duration" DOUBLE PRECISION NOT NULL,
    "watched" BOOLEAN NOT NULL DEFAULT false,
    "updated" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "YoutubeProgress_pkey" PRIMARY KEY ("user","video")
);

-- CreateTable
CREATE TABLE "YoutubeSettings" (
    "user" TEXT NOT NULL,
    "folder" TEXT,
    "preset" TEXT NOT NULL DEFAULT 'compatible',
    "height" INTEGER NOT NULL DEFAULT 1080,
    "subLangs" TEXT[] DEFAULT ARRAY['en']::TEXT[],
    "autoSubs" BOOLEAN NOT NULL DEFAULT true,
    "autoplay" BOOLEAN NOT NULL DEFAULT true,
    "sponsor" TEXT NOT NULL DEFAULT 'off',
    "watchedAt" INTEGER NOT NULL DEFAULT 92,
    "paused" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "YoutubeSettings_pkey" PRIMARY KEY ("user")
);

-- CreateIndex
CREATE INDEX "YoutubeVideo_channel_published_idx" ON "YoutubeVideo"("channel", "published");

-- CreateIndex
CREATE INDEX "YoutubePlaylistEntry_playlist_position_idx" ON "YoutubePlaylistEntry"("playlist", "position");

-- CreateIndex
CREATE INDEX "YoutubeSource_owner_idx" ON "YoutubeSource"("owner");

-- CreateIndex
CREATE INDEX "YoutubeSource_due_idx" ON "YoutubeSource"("due");

-- CreateIndex
CREATE UNIQUE INDEX "YoutubeSource_owner_kind_remote_key" ON "YoutubeSource"("owner", "kind", "remote");

-- CreateIndex
CREATE INDEX "YoutubeCopy_state_priority_due_idx" ON "YoutubeCopy"("state", "priority", "due");

-- CreateIndex
CREATE INDEX "YoutubeCopy_item_idx" ON "YoutubeCopy"("item");

-- CreateIndex
CREATE INDEX "YoutubeCopy_source_state_idx" ON "YoutubeCopy"("source", "state");

-- CreateIndex
CREATE INDEX "YoutubeCopy_owner_state_idx" ON "YoutubeCopy"("owner", "state");

-- CreateIndex
CREATE INDEX "YoutubeCopy_mount_idx" ON "YoutubeCopy"("mount");

-- CreateIndex
CREATE UNIQUE INDEX "YoutubeCopy_owner_video_key" ON "YoutubeCopy"("owner", "video");

-- CreateIndex
CREATE INDEX "YoutubeProgress_user_updated_idx" ON "YoutubeProgress"("user", "updated");

-- AddForeignKey
ALTER TABLE "YoutubeSubtitle" ADD CONSTRAINT "YoutubeSubtitle_video_fkey" FOREIGN KEY ("video") REFERENCES "YoutubeVideo"("id") ON DELETE CASCADE ON UPDATE CASCADE;

