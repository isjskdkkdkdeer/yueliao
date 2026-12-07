CREATE TABLE `friend_requests` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`sender_account_id` integer NOT NULL,
	`recipient_account_id` integer NOT NULL,
	`recipient_alias` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `friend_requests_sender_recipient` ON `friend_requests` (`sender_account_id`, `recipient_account_id`);
--> statement-breakpoint
CREATE INDEX `friend_requests_recipient_status` ON `friend_requests` (`recipient_account_id`, `status`);
--> statement-breakpoint
CREATE TRIGGER `friend_requests_accepted_insert_contacts` AFTER UPDATE OF `status` ON `friend_requests` FOR EACH ROW WHEN OLD.`status` = 'pending' AND NEW.`status` = 'accepted' BEGIN
	INSERT INTO `contacts` (`owner_account_id`, `name`, `phone`, `note`, `yueliao_id`, `created_at`) SELECT NEW.`sender_account_id`, NEW.`recipient_alias`, '', '越聊 ID：' || (SELECT `yueliao_id` FROM `accounts` WHERE `id` = NEW.`recipient_account_id`), (SELECT `yueliao_id` FROM `accounts` WHERE `id` = NEW.`recipient_account_id`), CAST(strftime('%s', 'now') AS INTEGER) * 1000 WHERE NOT EXISTS (SELECT 1 FROM `contacts` WHERE `owner_account_id` = NEW.`sender_account_id` AND `yueliao_id` = (SELECT `yueliao_id` FROM `accounts` WHERE `id` = NEW.`recipient_account_id`));
	INSERT INTO `contacts` (`owner_account_id`, `name`, `phone`, `note`, `yueliao_id`, `created_at`) SELECT NEW.`recipient_account_id`, (SELECT `profile_name` FROM `accounts` WHERE `id` = NEW.`sender_account_id`), '', '越聊 ID：' || (SELECT `yueliao_id` FROM `accounts` WHERE `id` = NEW.`sender_account_id`), (SELECT `yueliao_id` FROM `accounts` WHERE `id` = NEW.`sender_account_id`), CAST(strftime('%s', 'now') AS INTEGER) * 1000 WHERE NOT EXISTS (SELECT 1 FROM `contacts` WHERE `owner_account_id` = NEW.`recipient_account_id` AND `yueliao_id` = (SELECT `yueliao_id` FROM `accounts` WHERE `id` = NEW.`sender_account_id`));
END;
