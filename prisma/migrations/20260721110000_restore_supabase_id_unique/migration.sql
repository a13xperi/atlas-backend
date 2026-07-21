-- Restore DB-level uniqueness on users."supabaseId".
--
-- Background: 18810d2 (Supabase auth migration) shipped `supabaseId @unique`,
-- which made the startup `prisma db push` fail against production and blocked
-- deploys; 39c7b26 (2026-04-03) removed the @unique as a hotfix, leaving only a
-- plain index. Since then uniqueness has been enforced only "in practice" —
-- but the auto-link path in middleware/auth.ts (findFirst + update) can race
-- two concurrent first-logins into two users holding the same supabaseId.
--
-- This migration makes the constraint safe to restore:
--   1. Dedupe: for each supabaseId held by more than one user, keep the
--      earliest-created user and NULL the link on the rest. Unlinked users
--      re-link by email on their next login (the auto-link path).
--   2. Swap the plain index for a unique index, using the name Prisma
--      expects for `@unique` (users_supabaseId_key).
--
-- NULLs are fine: Postgres unique indexes treat NULLs as distinct, so the
-- many legacy users with supabaseId = NULL never conflict.
--
-- Idempotent (IF EXISTS / IF NOT EXISTS + a no-op dedupe on clean data), so
-- applying it against a database db push already migrated is a no-op.
--
-- ⚠ ORDERING: this SQL must be applied to production BEFORE deploying the
-- schema that re-adds @unique — startup `prisma db push` only creates the
-- index and will crash-loop if duplicates still exist. See PR runbook.

UPDATE "users" u
SET "supabaseId" = NULL
WHERE u."supabaseId" IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM "users" k
    WHERE k."supabaseId" = u."supabaseId"
      AND (k."createdAt" < u."createdAt"
           OR (k."createdAt" = u."createdAt" AND k."id" < u."id"))
  );

DROP INDEX IF EXISTS "users_supabaseId_idx";

CREATE UNIQUE INDEX IF NOT EXISTS "users_supabaseId_key" ON "users"("supabaseId");
