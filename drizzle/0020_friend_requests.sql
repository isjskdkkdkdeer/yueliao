CREATE TABLE friend_requests (
  id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  sender_account_id integer NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  recipient_account_id integer NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  recipient_alias text NOT NULL,
  status text DEFAULT 'pending' NOT NULL CHECK (status IN ('pending','accepted','declined')),
  created_at integer NOT NULL,
  updated_at integer NOT NULL,
  CHECK (sender_account_id <> recipient_account_id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX friend_requests_pending_pair
ON friend_requests(min(sender_account_id,recipient_account_id),max(sender_account_id,recipient_account_id))
WHERE status = 'pending';
--> statement-breakpoint
CREATE INDEX friend_requests_recipient_status ON friend_requests(recipient_account_id,status,id);
--> statement-breakpoint
CREATE INDEX friend_requests_sender_updated ON friend_requests(sender_account_id,updated_at);
--> statement-breakpoint
CREATE TRIGGER friend_requests_accept_contacts
AFTER UPDATE OF status ON friend_requests
WHEN OLD.status = 'pending' AND NEW.status = 'accepted'
BEGIN
  INSERT INTO contacts(owner_account_id,name,phone,note,yueliao_id,created_at)
  SELECT s.id, NEW.recipient_alias, '', '越聊 ID：' || r.yueliao_id, r.yueliao_id, NEW.updated_at
  FROM accounts AS s JOIN accounts AS r
  WHERE s.id = NEW.sender_account_id AND r.id = NEW.recipient_account_id
  ON CONFLICT(owner_account_id,yueliao_id) WHERE owner_account_id IS NOT NULL AND yueliao_id <> ''
  DO NOTHING;
  INSERT INTO contacts(owner_account_id,name,phone,note,yueliao_id,created_at)
  SELECT r.id, COALESCE(NULLIF(TRIM(s.profile_name),''),s.yueliao_id), '', '越聊 ID：' || s.yueliao_id, s.yueliao_id, NEW.updated_at
  FROM accounts AS s JOIN accounts AS r
  WHERE s.id = NEW.sender_account_id AND r.id = NEW.recipient_account_id
  ON CONFLICT(owner_account_id,yueliao_id) WHERE owner_account_id IS NOT NULL AND yueliao_id <> ''
  DO NOTHING;
END;
