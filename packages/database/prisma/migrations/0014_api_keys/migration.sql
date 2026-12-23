-- API keys. They replace Git access tokens (Credential rows of kind 'token'); SSH keys stay.

-- CreateTable
CREATE TABLE "ApiKey" (
    "id" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "hint" TEXT NOT NULL DEFAULT '',
    "name" TEXT NOT NULL,
    "creator" TEXT NOT NULL,
    "instance" BOOLEAN NOT NULL DEFAULT false,
    "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "anyone" BOOLEAN NOT NULL DEFAULT false,
    "users" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "created" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires" TIMESTAMP(3),
    "revoked" TIMESTAMP(3),

    CONSTRAINT "ApiKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApiKeyUse" (
    "key" TEXT NOT NULL,
    "user" TEXT NOT NULL,
    "first" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApiKeyUse_pkey" PRIMARY KEY ("key","user")
);

-- CreateIndex
CREATE UNIQUE INDEX "ApiKey_digest_key" ON "ApiKey"("digest");

-- CreateIndex
CREATE INDEX "ApiKey_creator_idx" ON "ApiKey"("creator");

-- CreateIndex
CREATE INDEX "ApiKeyUse_user_idx" ON "ApiKeyUse"("user");

-- Move Git access tokens. Both tables identify a secret by its SHA-256, so existing clones keep
-- working with the token they have. The new keys only work for Git, as the tokens did, and like them
-- never expire.
INSERT INTO "ApiKey" ("id", "digest", "name", "creator", "scopes", "created")
SELECT gen_random_uuid()::text, "id", "label", "user",
       CASE WHEN "write" THEN ARRAY['git.read', 'git.write'] ELSE ARRAY['git.read'] END,
       "created"
FROM "Credential"
WHERE "kind" = 'token';

DELETE FROM "Credential" WHERE "kind" = 'token';
