CREATE TABLE call_signals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contact_id INTEGER,
  contact_name TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ringing',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
