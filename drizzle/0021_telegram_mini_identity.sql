ALTER TABLE `accounts` ADD COLUMN `telegram_user_id` text;
--> statement-breakpoint
CREATE UNIQUE INDEX `accounts_telegram_user_id_unique` ON `accounts` (`telegram_user_id`);
