CREATE TABLE `accounts_new` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`email` text,
	`password_hash` text DEFAULT '' NOT NULL,
	`telegram_id` text,
	`yueliao_id` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
INSERT INTO `accounts_new` (`id`, `email`, `password_hash`, `telegram_id`, `yueliao_id`, `created_at`)
SELECT `id`, `email`, `password_hash`, NULL,
	CASE WHEN `yueliao_id` LIKE 'VT%' THEN substr(`yueliao_id`, 3) ELSE `yueliao_id` END,
	`created_at`
FROM `accounts`;
--> statement-breakpoint
DROP TABLE `accounts`;
--> statement-breakpoint
ALTER TABLE `accounts_new` RENAME TO `accounts`;
--> statement-breakpoint
CREATE UNIQUE INDEX `accounts_email_unique` ON `accounts` (`email`);
--> statement-breakpoint
CREATE UNIQUE INDEX `accounts_telegram_id_unique` ON `accounts` (`telegram_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `accounts_yueliao_id_unique` ON `accounts` (`yueliao_id`);
--> statement-breakpoint
UPDATE `contacts` SET `yueliao_id` = substr(`yueliao_id`, 3) WHERE `yueliao_id` LIKE 'VT%';
--> statement-breakpoint
UPDATE `contacts` SET `note` = '越聊 ID：' || substr(`note`, length('越聊 ID：VT') + 1) WHERE `note` LIKE '越聊 ID：VT%';
--> statement-breakpoint
UPDATE `settings` SET `value` = substr(`value`, 3) WHERE `key` = 'account_id' AND `value` LIKE 'VT%';
