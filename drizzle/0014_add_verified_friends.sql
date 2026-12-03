CREATE TABLE IF NOT EXISTS friend_profiles (
  account_id integer PRIMARY KEY NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  public_id text NOT NULL UNIQUE
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS friend_sessions (
  token_digest text PRIMARY KEY NOT NULL,
  account_id integer NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  credential_digest text NOT NULL,
  expires_at integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS friend_sessions_expiry_idx ON friend_sessions (expires_at);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS friend_links (
  id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  account_low integer NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  account_high integer NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  requested_by integer NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  status text NOT NULL CHECK(status IN ('pending', 'accepted', 'declined')),
  updated_at integer NOT NULL,
  UNIQUE(account_low, account_high),
  CHECK(account_low < account_high),
  CHECK(requested_by IN (account_low, account_high))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS friend_links_high_idx ON friend_links (account_high);
