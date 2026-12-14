CREATE SCHEMA IF NOT EXISTS expense_private;
REVOKE ALL ON SCHEMA expense_private FROM PUBLIC, anon, authenticated;

CREATE FUNCTION expense_private.utc_timestamp() RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$ SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') $$;

CREATE TABLE expense_private.entries (
  id text PRIMARY KEY,
  date text NOT NULL,
  time text,
  type text NOT NULL CHECK (type IN ('in', 'out')),
  amount double precision NOT NULL CHECK (amount > 0),
  cur text NOT NULL CHECK (cur IN ('USD', 'KHR')),
  cat text NOT NULL,
  note text NOT NULL DEFAULT '',
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'bank', 'repeat')),
  bank text,
  counterparty text,
  ref text,
  recurring_id text,
  dedupe_key text UNIQUE,
  created_at text NOT NULL DEFAULT expense_private.utc_timestamp(),
  updated_at text NOT NULL DEFAULT expense_private.utc_timestamp()
);
CREATE INDEX entries_date ON expense_private.entries(date);
CREATE INDEX entries_counterparty ON expense_private.entries(counterparty, type);

CREATE TABLE expense_private.alerts (
  id text PRIMARY KEY,
  raw_text text NOT NULL,
  channel text NOT NULL CHECK (channel IN ('telegram', 'sms', 'paste')),
  status text NOT NULL CHECK (status IN ('pending', 'logged', 'dismissed', 'duplicate')),
  reasons text NOT NULL DEFAULT '',
  parsed text,
  entry_id text,
  dedupe_key text,
  received_at text NOT NULL DEFAULT expense_private.utc_timestamp()
);
CREATE INDEX alerts_status ON expense_private.alerts(status, received_at);
CREATE INDEX alerts_dedupe ON expense_private.alerts(dedupe_key);
CREATE INDEX alerts_entry ON expense_private.alerts(entry_id);

CREATE TABLE expense_private.recurring (
  id text PRIMARY KEY,
  name text NOT NULL,
  type text NOT NULL CHECK (type IN ('in', 'out')),
  amount double precision NOT NULL,
  cur text NOT NULL CHECK (cur IN ('USD', 'KHR')),
  cat text NOT NULL,
  note text NOT NULL DEFAULT '',
  freq text NOT NULL CHECK (freq IN ('daily', 'weekly', 'monthly', 'yearly')),
  every_n integer NOT NULL DEFAULT 1,
  anchor_day integer NOT NULL,
  start_date text NOT NULL,
  end_date text,
  next_date text,
  active integer NOT NULL DEFAULT 1,
  created_at text NOT NULL DEFAULT expense_private.utc_timestamp()
);

CREATE TABLE expense_private.loans (
  id text PRIMARY KEY,
  person text NOT NULL,
  dir text NOT NULL CHECK (dir IN ('lent', 'borrowed')),
  amount double precision NOT NULL CHECK (amount > 0),
  cur text NOT NULL CHECK (cur IN ('USD', 'KHR')),
  date text NOT NULL,
  due_date text,
  note text NOT NULL DEFAULT '',
  entry_id text,
  created_at text NOT NULL DEFAULT expense_private.utc_timestamp()
);

CREATE TABLE expense_private.loan_payments (
  id text PRIMARY KEY,
  loan_id text NOT NULL REFERENCES expense_private.loans(id) ON DELETE CASCADE,
  date text NOT NULL,
  amount double precision NOT NULL CHECK (amount > 0),
  note text NOT NULL DEFAULT '',
  entry_id text,
  created_at text NOT NULL DEFAULT expense_private.utc_timestamp()
);
CREATE INDEX loan_payments_loan ON expense_private.loan_payments(loan_id);

CREATE TABLE expense_private.settings (
  k text PRIMARY KEY,
  v text NOT NULL
);

REVOKE ALL ON ALL TABLES IN SCHEMA expense_private FROM PUBLIC, anon, authenticated;
