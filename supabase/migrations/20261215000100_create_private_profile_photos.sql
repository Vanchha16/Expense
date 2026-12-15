INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('expense-profile-photos', 'expense-profile-photos', false, 1048576, ARRAY['image/jpeg']);

CREATE POLICY "Read own Expense profile photo"
ON storage.objects FOR SELECT TO authenticated
USING (
  bucket_id = 'expense-profile-photos'
  AND name = (SELECT auth.uid())::text || '/avatar.jpg'
);

CREATE POLICY "Upload own Expense profile photo"
ON storage.objects FOR INSERT TO authenticated
WITH CHECK (
  bucket_id = 'expense-profile-photos'
  AND name = (SELECT auth.uid())::text || '/avatar.jpg'
);

CREATE POLICY "Replace own Expense profile photo"
ON storage.objects FOR UPDATE TO authenticated
USING (
  bucket_id = 'expense-profile-photos'
  AND name = (SELECT auth.uid())::text || '/avatar.jpg'
)
WITH CHECK (
  bucket_id = 'expense-profile-photos'
  AND name = (SELECT auth.uid())::text || '/avatar.jpg'
);
