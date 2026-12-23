-- Each revision's definition compressed for download, filled in on first use.

-- AlterTable
ALTER TABLE "GameRevision" ADD COLUMN "compressed" BYTEA;

-- Brotli output doesn't compress further.
ALTER TABLE "GameRevision" ALTER COLUMN "compressed" SET STORAGE EXTERNAL;
