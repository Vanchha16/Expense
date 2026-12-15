// SQLite through Node's built-in driver (node:sqlite): no database server, no native add-ons.
// All data lives in one file (DB_PATH, default ./data/money.db). Back it up by copying that file.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const NOW = "(strftime('%Y-%m-%dT%H:%M:%fZ','now'))"; // UTC timestamps, ISO 8601

const SCHEMA = `
CREATE TABLE IF NOT EXISTS entries (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,                       -- YYYY-MM-DD, local date
  time TEXT,                                -- HH:MM, local time
  type TEXT NOT NULL CHECK (type IN ('in','out')),
  amount REAL NOT NULL CHECK (amount > 0),
  cur TEXT NOT NULL CHECK (cur IN ('USD','KHR')),
  cat TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','bank','repeat')),
  bank TEXT,
  counterparty TEXT,
  ref TEXT,
  recurring_id TEXT,
  dedupe_key TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT ${NOW},
  updated_at TEXT NOT NULL DEFAULT ${NOW}
);
CREATE INDEX IF NOT EXISTS ix_entries_date ON entries(date);
CREATE INDEX IF NOT EXISTS ix_entries_counterparty ON entries(counterparty, type);

CREATE TABLE IF NOT EXISTS telegram_quick_adds (
  message_key TEXT NOT NULL PRIMARY KEY
);

CREATE TABLE IF NOT EXISTS alerts (
  id TEXT PRIMARY KEY,
  raw_text TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('telegram','sms','paste')),
  status TEXT NOT NULL CHECK (status IN ('pending','logged','dismissed','duplicate')),
  reasons TEXT NOT NULL DEFAULT '',
  parsed TEXT,                              -- JSON
  entry_id TEXT,
  dedupe_key TEXT,
  received_at TEXT NOT NULL DEFAULT ${NOW}
);
CREATE INDEX IF NOT EXISTS ix_alerts_status ON alerts(status, received_at);
CREATE INDEX IF NOT EXISTS ix_alerts_dedupe ON alerts(dedupe_key);
CREATE INDEX IF NOT EXISTS ix_alerts_entry ON alerts(entry_id);

CREATE TABLE IF NOT EXISTS recurring (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('in','out')),
  amount REAL NOT NULL,
  cur TEXT NOT NULL CHECK (cur IN ('USD','KHR')),
  cat TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  freq TEXT NOT NULL CHECK (freq IN ('daily','weekly','monthly','yearly')),
  every_n INTEGER NOT NULL DEFAULT 1,
  anchor_day INTEGER NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT,
  next_date TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT ${NOW}
);

CREATE TABLE IF NOT EXISTS loans (
  id TEXT PRIMARY KEY,
  person TEXT NOT NULL,
  dir TEXT NOT NULL CHECK (dir IN ('lent','borrowed')),  -- lent: they owe you; borrowed: you owe them
  amount REAL NOT NULL CHECK (amount > 0),
  cur TEXT NOT NULL CHECK (cur IN ('USD','KHR')),
  date TEXT NOT NULL,
  due_date TEXT,
  note TEXT NOT NULL DEFAULT '',
  entry_id TEXT,                            -- the money in/out entry it logged, if any
  created_at TEXT NOT NULL DEFAULT ${NOW}
);

CREATE TABLE IF NOT EXISTS loan_payments (
  id TEXT PRIMARY KEY,
  loan_id TEXT NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  amount REAL NOT NULL CHECK (amount > 0),
  note TEXT NOT NULL DEFAULT '',
  entry_id TEXT,
  created_at TEXT NOT NULL DEFAULT ${NOW}
);
CREATE INDEX IF NOT EXISTS ix_loan_payments_loan ON loan_payments(loan_id);

-- Meeting transcriber: one meeting has many segments (one per spoken phrase).
CREATE TABLE IF NOT EXISTS meetings (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  started_at TEXT NOT NULL DEFAULT ${NOW},
  ended_at TEXT,
  audio_path TEXT,                          -- relative to AUDIO_DIR
  job_status TEXT NOT NULL DEFAULT 'idle' CHECK (job_status IN ('idle','processing','done','failed')),
  job_error TEXT,
  created_at TEXT NOT NULL DEFAULT ${NOW}
);

CREATE TABLE IF NOT EXISTS segments (
  id TEXT PRIMARY KEY,
  meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  start_ms INTEGER NOT NULL DEFAULT 0,
  end_ms INTEGER NOT NULL DEFAULT 0,
  speaker TEXT NOT NULL DEFAULT 'Speaker 1',
  source_lang TEXT NOT NULL CHECK (source_lang IN ('km','en')),
  text_km TEXT NOT NULL DEFAULT '',
  text_en TEXT NOT NULL DEFAULT '',
  translate_ok INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT ${NOW},
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_segments_meeting ON segments(meeting_id, start_ms);

CREATE TABLE IF NOT EXISTS settings (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
);
`;

export function connect(dbPath) {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  return db;
}
