ALTER TABLE call_signals ADD COLUMN callee_account_id INTEGER;
--> statement-breakpoint
ALTER TABLE call_signals ADD COLUMN accepted_at INTEGER;
--> statement-breakpoint
ALTER TABLE call_signals ADD COLUMN answer_key TEXT;
--> statement-breakpoint
ALTER TABLE call_signals ADD COLUMN caller_ready INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE call_signals ADD COLUMN callee_ready INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE INDEX call_signals_callee_status_id ON call_signals (callee_account_id, status, id);
--> statement-breakpoint
ALTER TABLE call_captions ADD COLUMN author_account_id INTEGER;
--> statement-breakpoint
ALTER TABLE call_captions ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
