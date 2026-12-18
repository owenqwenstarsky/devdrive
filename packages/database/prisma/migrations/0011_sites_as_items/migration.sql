-- Sites become Drive items. Each site gets an Item of kind 'site' with the same id, in its owner's
-- My Drive root, so existing site ids, editor links and agents' references keep working. The Item's
-- name replaces Site.title, so names can't contain slashes or control characters.
INSERT INTO "Item" ("id", "owner", "parent", "name", "kind", "tags", "size", "head", "updated", "live")
SELECT
    s."id",
    s."owner",
    NULL,
    CASE
        WHEN btrim(regexp_replace(s."title", '[/\\[:cntrl:]]', '-', 'g')) IN ('', '.', '..') THEN 'Site'
        ELSE btrim(regexp_replace(s."title", '[/\\[:cntrl:]]', '-', 'g'))
    END,
    'site',
    ARRAY[]::TEXT[],
    s."draftBytes",
    0,
    s."edited",
    false
FROM "Site" s
WHERE NOT EXISTS (SELECT 1 FROM "Item" i WHERE i."id" = s."id");

-- AddForeignKey
ALTER TABLE "Site" ADD CONSTRAINT "Site_id_fkey" FOREIGN KEY ("id") REFERENCES "Item"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AlterTable
ALTER TABLE "Site" DROP COLUMN "title";
