-- Migration: create_base_resumes
-- M7: History + storage on Supabase
--
-- Creates the `base_resumes` table for the base-resume library (D7).
-- Each user may store up to 5 base resumes. The hard limit is enforced both:
--   (a) in the API layer (lib/db/tailorings.ts + /api/base-resumes route), AND
--   (b) here via a BEFORE INSERT trigger so no race condition can bypass it.
--
-- ⚠ APPLY ONLY WITH VARUN'S SIGN-OFF — this is a live DB migration.

-- ---------------------------------------------------------------------------
-- base_resumes table
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS base_resumes (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL DEFAULT '',
  latex      TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Index for per-user library lookups.
CREATE INDEX IF NOT EXISTS base_resumes_user_id_created_at_idx
  ON base_resumes (user_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- DB-level max-5-per-user enforcement via trigger
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION check_base_resumes_limit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  IF (
    SELECT COUNT(*)
    FROM base_resumes
    WHERE user_id = NEW.user_id
  ) >= 5 THEN
    RAISE EXCEPTION 'base_resumes_limit_exceeded: a user may have at most 5 base resumes';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER base_resumes_limit_trigger
  BEFORE INSERT ON base_resumes
  FOR EACH ROW EXECUTE FUNCTION check_base_resumes_limit();

-- ---------------------------------------------------------------------------
-- Row-Level Security
-- ---------------------------------------------------------------------------

ALTER TABLE base_resumes ENABLE ROW LEVEL SECURITY;

CREATE POLICY "base_resumes_select_own"
  ON base_resumes FOR SELECT
  USING (user_id = auth.uid());

CREATE POLICY "base_resumes_insert_own"
  ON base_resumes FOR INSERT
  WITH CHECK (user_id = auth.uid());

CREATE POLICY "base_resumes_update_own"
  ON base_resumes FOR UPDATE
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

CREATE POLICY "base_resumes_delete_own"
  ON base_resumes FOR DELETE
  USING (user_id = auth.uid());
