CREATE TABLE "ShareLink" ("id" TEXT PRIMARY KEY, "item" TEXT NOT NULL REFERENCES "Item"("id") ON DELETE CASCADE, "version" INTEGER NOT NULL, "expires" TIMESTAMP(3) NOT NULL);
CREATE INDEX "ShareLink_item_idx" ON "ShareLink"("item");
CREATE TABLE "Preview" ("item" TEXT PRIMARY KEY REFERENCES "Item"("id") ON DELETE CASCADE, "head" INTEGER NOT NULL, "content" TEXT NOT NULL);
CREATE INDEX preview_text ON "Preview" USING GIN (to_tsvector('simple', content));
