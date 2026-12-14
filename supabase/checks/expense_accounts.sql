-- Run with `supabase db query --remote=<project-ref> --file supabase/checks/expense_accounts.sql`.
BEGIN;

SET LOCAL ROLE expense_member;
SELECT set_config('expense.account_id', 'b0924ade-3f70-40ee-9310-155d4633736d', true);
INSERT INTO expense_accounts.entries (id, date, type, amount, cur, cat, dedupe_key)
VALUES ('backup-entry', '2026-12-14', 'out', 1, 'USD', 'Other', 'backup-key');
INSERT INTO expense_accounts.settings (k, v) VALUES ('rate', '1000');

SELECT set_config('expense.account_id', '6a471c9d-23b3-4bf0-bc10-54154dc4a223', true);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM expense_accounts.entries) OR EXISTS (SELECT 1 FROM expense_accounts.settings) THEN
    RAISE EXCEPTION 'An account saw another account''s entries or settings';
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
DELETE FROM expense_accounts.entries;
DELETE FROM expense_accounts.settings;

SELECT set_config('expense.account_id', 'b0924ade-3f70-40ee-9310-155d4633736d', true);
DO $$
BEGIN
  IF (SELECT amount FROM expense_accounts.entries WHERE id = 'backup-entry') IS DISTINCT FROM 1.0
    OR (SELECT v FROM expense_accounts.settings WHERE k = 'rate') IS DISTINCT FROM '1000' THEN
    RAISE EXCEPTION 'An account affected another account during restore';
  END IF;
END
$$;

RESET ROLE;
ROLLBACK;
