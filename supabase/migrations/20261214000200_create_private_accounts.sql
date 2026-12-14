CREATE SCHEMA expense_accounts;
REVOKE ALL ON SCHEMA expense_accounts FROM PUBLIC, anon, authenticated;

CREATE ROLE expense_member NOLOGIN NOINHERIT;
GRANT expense_member TO postgres;
GRANT USAGE ON SCHEMA expense_accounts, expense_private TO expense_member;
GRANT EXECUTE ON FUNCTION expense_private.utc_timestamp() TO expense_member;

CREATE TABLE expense_accounts.configuration (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  owner_id uuid NOT NULL
);

CREATE FUNCTION expense_accounts.current_owner() RETURNS uuid
LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$ SELECT nullif(current_setting('expense.account_id', true), '')::uuid $$;

DO $$
DECLARE
  relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['entries', 'alerts', 'recurring', 'loans', 'loan_payments', 'settings'] LOOP
    EXECUTE format('CREATE TABLE expense_accounts.%I (LIKE expense_private.%I INCLUDING DEFAULTS INCLUDING CONSTRAINTS)', relation, relation);
    EXECUTE format('ALTER TABLE expense_accounts.%I ADD COLUMN account_id uuid NOT NULL DEFAULT expense_accounts.current_owner()', relation);
    EXECUTE format('ALTER TABLE expense_accounts.%I ADD PRIMARY KEY (account_id, %I)', relation, CASE WHEN relation = 'settings' THEN 'k' ELSE 'id' END);
    EXECUTE format('ALTER TABLE expense_accounts.%I ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON expense_accounts.%I TO expense_member', relation);
    EXECUTE format('CREATE POLICY account_scope ON expense_accounts.%I TO expense_member USING (account_id = (SELECT expense_accounts.current_owner())) WITH CHECK (account_id = (SELECT expense_accounts.current_owner()))', relation);
  END LOOP;
END
$$;

ALTER TABLE expense_accounts.entries ADD UNIQUE (account_id, dedupe_key);
ALTER TABLE expense_accounts.loan_payments ADD FOREIGN KEY (account_id, loan_id)
  REFERENCES expense_accounts.loans (account_id, id) ON DELETE CASCADE;

CREATE INDEX accounts_entries_date ON expense_accounts.entries (account_id, date);
CREATE INDEX accounts_entries_counterparty ON expense_accounts.entries (account_id, counterparty, type);
CREATE INDEX accounts_alerts_status ON expense_accounts.alerts (account_id, status, received_at);
CREATE INDEX accounts_alerts_dedupe ON expense_accounts.alerts (account_id, dedupe_key);
CREATE INDEX accounts_alerts_entry ON expense_accounts.alerts (account_id, entry_id);
CREATE INDEX accounts_loan_payments ON expense_accounts.loan_payments (account_id, loan_id);

CREATE FUNCTION expense_accounts.activate(owner uuid) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
DECLARE
  relation text;
BEGIN
  -- Every request through the shared-code release takes the shared form of this lock.
  -- Copy the ledger and flip sign-in mode together, after any active requests commit.
  PERFORM pg_advisory_xact_lock(663099165);
  IF EXISTS (SELECT 1 FROM expense_accounts.configuration) THEN
    RAISE EXCEPTION 'Expense accounts are already enabled';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = owner AND email_confirmed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'The Expense owner must be a confirmed Supabase user';
  END IF;
  FOREACH relation IN ARRAY ARRAY['entries', 'alerts', 'recurring', 'loans', 'loan_payments', 'settings'] LOOP
    EXECUTE format('INSERT INTO expense_accounts.%I SELECT source.*, $1 FROM expense_private.%I AS source', relation, relation) USING owner;
  END LOOP;
  INSERT INTO expense_accounts.configuration (owner_id) VALUES (owner);
END
$$;

REVOKE EXECUTE ON FUNCTION expense_accounts.activate(uuid) FROM PUBLIC, anon, authenticated, expense_member;
