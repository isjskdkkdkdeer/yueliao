ALTER TABLE `accounts` ADD COLUMN `profile_name` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `accounts` ADD COLUMN `profile_picture` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `accounts` ADD COLUMN `telegram_username` text DEFAULT '' NOT NULL;
--> statement-breakpoint
CREATE TABLE `account_sessions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`token_hash` text NOT NULL,
	`account_id` integer NOT NULL REFERENCES `accounts`(`id`),
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `account_sessions_token_hash_unique` ON `account_sessions` (`token_hash`);
--> statement-breakpoint
ALTER TABLE `call_signals` ADD COLUMN `from_account_id` integer;
