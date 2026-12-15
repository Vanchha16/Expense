-- Run with psql and ON_ERROR_STOP=1 against a migrated Supabase database. Writes are rolled back.
BEGIN;

SET LOCAL ROLE expense_member;
SELECT set_config('expense.account_id', 'b0924ade-3f70-40ee-9310-155d4633736d', true);
INSERT INTO expense_accounts.entries (id, date, type, amount, cur, cat, dedupe_key)
VALUES ('backup-entry', '2026-12-14', 'out', 1, 'USD', 'Other', 'backup-key');
INSERT INTO expense_accounts.settings (k, v) VALUES ('rate', '1000');
INSERT INTO expense_accounts.telegram_quick_adds (message_key) VALUES ('quick-add-test') ON CONFLICT DO NOTHING;
INSERT INTO expense_accounts.telegram_quick_adds (message_key) VALUES ('quick-add-test') ON CONFLICT DO NOTHING;

SELECT set_config('expense.account_id', '6a471c9d-23b3-4bf0-bc10-54154dc4a223', true);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM expense_accounts.entries) OR EXISTS (SELECT 1 FROM expense_accounts.settings) THEN
    RAISE EXCEPTION 'An account saw another account''s entries or settings';
  END IF;
  IF EXISTS (SELECT 1 FROM expense_accounts.telegram_quick_adds) THEN
    RAISE EXCEPTION 'An account saw another account''s Telegram messages';
  END IF;
  BEGIN
    INSERT INTO expense_accounts.settings (k, v, account_id)
    VALUES ('other', 'private', 'b0924ade-3f70-40ee-9310-155d4633736d');
    RAISE EXCEPTION 'An account wrote another account''s settings';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END
$$;

-- Accounts can import copies of the same backup, with identical record IDs and bank references.
INSERT INTO expense_accounts.entries (id, date, type, amount, cur, cat, dedupe_key)
VALUES ('backup-entry', '2026-12-14', 'out', 2, 'USD', 'Other', 'backup-key');
INSERT INTO expense_accounts.settings (k, v) VALUES ('rate', '2000');
INSERT INTO expense_accounts.telegram_quick_adds (message_key) VALUES ('quick-add-test');
DELETE FROM expense_accounts.entries;
DELETE FROM expense_accounts.settings;

SELECT set_config('expense.account_id', 'b0924ade-3f70-40ee-9310-155d4633736d', true);
DO $$
BEGIN
  IF (SELECT amount FROM expense_accounts.entries WHERE id = 'backup-entry') IS DISTINCT FROM 1.0
    OR (SELECT v FROM expense_accounts.settings WHERE k = 'rate') IS DISTINCT FROM '1000' THEN
    RAISE EXCEPTION 'An account affected another account during restore';
  END IF;
  IF (SELECT count(*) FROM expense_accounts.telegram_quick_adds WHERE message_key = 'quick-add-test') <> 1 THEN
    RAISE EXCEPTION 'A Telegram message must be deduplicated within its own account';
  END IF;
END
$$;

RESET ROLE;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'expense-profile-photos' AND NOT public
    AND file_size_limit = 1048576 AND allowed_mime_types = ARRAY['image/jpeg']) THEN
    RAISE EXCEPTION 'Expense profile photos require a private JPEG bucket with an upload limit';
  END IF;
END
$$;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'b0924ade-3f70-40ee-9310-155d4633736d', true);
INSERT INTO storage.objects (bucket_id, name, metadata)
VALUES ('expense-profile-photos', 'b0924ade-3f70-40ee-9310-155d4633736d/avatar.jpg', '{"version":1}');
UPDATE storage.objects SET metadata = '{"version":2}' WHERE bucket_id = 'expense-profile-photos';

SELECT set_config('request.jwt.claim.sub', '6a471c9d-23b3-4bf0-bc10-54154dc4a223', true);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'expense-profile-photos') THEN
    RAISE EXCEPTION 'An account saw another account''s profile photo';
  END IF;
  UPDATE storage.objects SET metadata = '{"version":3}' WHERE bucket_id = 'expense-profile-photos';
  IF FOUND THEN RAISE EXCEPTION 'An account replaced another account''s profile photo'; END IF;
  BEGIN
    INSERT INTO storage.objects (bucket_id, name)
    VALUES ('expense-profile-photos', 'b0924ade-3f70-40ee-9310-155d4633736d/avatar.jpg');
    RAISE EXCEPTION 'An account uploaded another account''s profile photo';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END
$$;

SELECT set_config('request.jwt.claim.sub', 'b0924ade-3f70-40ee-9310-155d4633736d', true);
DO $$
BEGIN
  IF (SELECT metadata->>'version' FROM storage.objects WHERE bucket_id = 'expense-profile-photos') IS DISTINCT FROM '2' THEN
    RAISE EXCEPTION 'The owner must be able to read and replace their profile photo';
  END IF;
END
$$;

RESET ROLE;
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claim.sub', '', true);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'expense-profile-photos') THEN
    RAISE EXCEPTION 'An unauthenticated request saw a profile photo';
  END IF;
END
$$;

RESET ROLE;
ROLLBACK;
