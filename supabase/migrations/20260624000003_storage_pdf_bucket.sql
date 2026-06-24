-- Migration: storage_pdf_bucket
-- M7: History + storage on Supabase
--
-- Creates a private Supabase Storage bucket for compiled PDFs.
-- Path convention: {user_id}/{tailoring_id}.pdf
--
-- Storage policies use Supabase's storage RLS system.
-- The bucket is PRIVATE (public = false) — PDFs are only accessible via signed URLs
-- generated server-side, never via direct public URLs.
--
-- ⚠ APPLY ONLY WITH VARUN'S SIGN-OFF — this is a live DB migration.
--
-- NOTE: Supabase Storage bucket creation via SQL requires the storage extension.
-- If your project uses the Supabase Dashboard UI, create the bucket there instead:
--   1. Go to Storage > New Bucket
--   2. Name: "pdfs"
--   3. Public: OFF (private)
-- Then apply only the policies below.

-- ---------------------------------------------------------------------------
-- Bucket (idempotent — safe to re-run)
-- ---------------------------------------------------------------------------

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'pdfs',
  'pdfs',
  false,       -- private; access via signed URLs only
  5242880,     -- 5 MB per file (a compiled resume PDF is typically < 500 KB)
  ARRAY['application/pdf']
)
ON CONFLICT (id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- Storage RLS policies
-- ---------------------------------------------------------------------------

-- Users may upload their own PDFs (path must start with their user_id).
CREATE POLICY "pdfs_insert_own"
  ON storage.objects FOR INSERT
  WITH CHECK (
    bucket_id = 'pdfs'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

-- Users may read (download) only their own PDFs.
CREATE POLICY "pdfs_select_own"
  ON storage.objects FOR SELECT
  USING (
    bucket_id = 'pdfs'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

-- Users may delete their own PDFs.
CREATE POLICY "pdfs_delete_own"
  ON storage.objects FOR DELETE
  USING (
    bucket_id = 'pdfs'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );
