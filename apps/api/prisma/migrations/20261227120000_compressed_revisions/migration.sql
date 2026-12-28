-- Each revision's definition as downloads send it, filled in after the first one.

-- AlterTable
ALTER TABLE "GameRevision" ADD COLUMN "compressed" BYTEA;

-- It is compressed already, so Postgres needn't try.
ALTER TABLE "GameRevision" ALTER COLUMN "compressed" SET STORAGE EXTERNAL;
