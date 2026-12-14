-- Single admin source of truth: auth.jwt() app_metadata.is_admin via public.is_admin().
-- Remove legacy user_roles checks from storage policies.

DROP POLICY IF EXISTS "customer_uploads_admin_all" ON storage.objects;
CREATE POLICY "customer_uploads_admin_all"
  ON storage.objects
  AS PERMISSIVE
  FOR ALL
  TO authenticated
  USING (
    bucket_id = 'customer-uploads'
    AND public.is_admin()
  )
  WITH CHECK (
    bucket_id = 'customer-uploads'
    AND public.is_admin()
  );