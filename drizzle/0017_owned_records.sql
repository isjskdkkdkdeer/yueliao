-- Legacy entries remain ownerless; do not assign them to the last logged-in account.
ALTER TABLE contacts ADD COLUMN owner_account_id integer;
--> statement-breakpoint
CREATE INDEX contacts_owner ON contacts(owner_account_id, id);
--> statement-breakpoint
ALTER TABLE calls ADD COLUMN owner_account_id integer;
--> statement-breakpoint
CREATE INDEX calls_owner ON calls(owner_account_id, id);
--> statement-breakpoint
ALTER TABLE translations ADD COLUMN owner_account_id integer;
--> statement-breakpoint
CREATE INDEX translations_owner ON translations(owner_account_id, id);
--> statement-breakpoint
ALTER TABLE glossary ADD COLUMN owner_account_id integer;
--> statement-breakpoint
CREATE INDEX glossary_owner ON glossary(owner_account_id, id);
--> statement-breakpoint
ALTER TABLE feedback ADD COLUMN owner_account_id integer;
--> statement-breakpoint
CREATE INDEX feedback_owner ON feedback(owner_account_id, id);
--> statement-breakpoint
CREATE UNIQUE INDEX contacts_owned_friend ON contacts(owner_account_id, yueliao_id) WHERE owner_account_id IS NOT NULL AND yueliao_id <> '';
--> statement-breakpoint
CREATE TABLE account_settings (account_id integer NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, key text NOT NULL, value text NOT NULL);
--> statement-breakpoint
CREATE UNIQUE INDEX account_settings_owner_key ON account_settings(account_id, key);
--> statement-breakpoint
CREATE INDEX account_sessions_owner ON account_sessions(account_id);
--> statement-breakpoint
CREATE INDEX conversations_contact_order ON conversations(contact_id,id);
--> statement-breakpoint
CREATE INDEX messages_conversation_order ON messages(conversation_id,id);
--> statement-breakpoint
ALTER TABLE messages ADD COLUMN client_id text;
--> statement-breakpoint
CREATE UNIQUE INDEX messages_conversation_client_id ON messages(conversation_id, client_id);
--> statement-breakpoint
ALTER TABLE messages ADD COLUMN source_lang text;
--> statement-breakpoint
ALTER TABLE messages ADD COLUMN delivered integer;
