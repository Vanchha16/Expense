CREATE TABLE expense_private.telegram_quick_adds (
  message_key text PRIMARY KEY
);
REVOKE ALL ON expense_private.telegram_quick_adds FROM PUBLIC, anon, authenticated;

CREATE TABLE expense_accounts.telegram_quick_adds (
  message_key text NOT NULL,
  account_id uuid NOT NULL DEFAULT expense_accounts.current_owner(),
  PRIMARY KEY (account_id, message_key)
);
ALTER TABLE expense_accounts.telegram_quick_adds ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON expense_accounts.telegram_quick_adds TO expense_member;
CREATE POLICY account_scope ON expense_accounts.telegram_quick_adds TO expense_member
  USING (account_id = (SELECT expense_accounts.current_owner()))
  WITH CHECK (account_id = (SELECT expense_accounts.current_owner()));

-- Include processed Telegram messages in the existing shared-code to private-account cutover.
CREATE OR REPLACE FUNCTION expense_accounts.activate(owner uuid) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
DECLARE
  relation text;
BEGIN
  -- Copy the data and flip sign-in mode together, after any active requests commit.
  PERFORM pg_advisory_xact_lock(663099165);
  IF EXISTS (SELECT 1 FROM expense_accounts.configuration) THEN
    RAISE EXCEPTION 'Expense accounts are already enabled';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = owner AND email_confirmed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'The Expense owner must be a confirmed Supabase user';
  END IF;
  FOREACH relation IN ARRAY ARRAY['entries', 'alerts', 'recurring', 'loans', 'loan_payments', 'settings', 'telegram_quick_adds'] LOOP
    EXECUTE format('INSERT INTO expense_accounts.%I SELECT source.*, $1 FROM expense_private.%I AS source', relation, relation) USING owner;
  END LOOP;
  INSERT INTO expense_accounts.configuration (owner_id) VALUES (owner);
END
$$;
