-- Migration: create_tailorings
-- M7: History + storage on Supabase
--
-- Creates the `tailorings` table per PLAN.md §3, with an additional `name` column
-- for named tailorings (D7). RLS is enabled so each user can only touch their own rows.
--
-- ⚠ APPLY ONLY WITH VARUN'S SIGN-OFF — this is a live DB migration.
-- Run with: supabase db push  OR  psql $DATABASE_URL -f this_file.sql

-- ---------------------------------------------------------------------------
-- tailorings table
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS tailorings (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  name         TEXT NOT NULL DEFAULT '',
  jd_snippet   TEXT NOT NULL DEFAULT '',
  keywords     JSONB NOT NULL DEFAULT '[]',
  pdf_path     TEXT NOT NULL DEFAULT '',
  latex        TEXT NOT NULL DEFAULT '',
  source_latex TEXT NOT NULL DEFAULT ''
);

-- Index for per-user history lookups (ORDER BY created_at DESC).
CREATE INDEX IF NOT EXISTS tailorings_user_id_created_at_idx
  ON tailorings (user_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Row-Level Security
-- ---------------------------------------------------------------------------

ALTER TABLE tailorings ENABLE ROW LEVEL SECURITY;

-- A user may only see their own rows.
CREATE POLICY "tailorings_select_own"
  ON tailorings FOR SELECT
  USING (user_id = auth.uid());

-- A user may only insert rows for themselves.
CREATE POLICY "tailorings_insert_own"
  ON tailorings FOR INSERT
  WITH CHECK (user_id = auth.uid());

-- A user may only update their own rows.
CREATE POLICY "tailorings_update_own"
  ON tailorings FOR UPDATE
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

-- A user may only delete their own rows.
CREATE POLICY "tailorings_delete_own"
  ON tailorings FOR DELETE
  USING (user_id = auth.uid());
