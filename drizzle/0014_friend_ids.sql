ALTER TABLE `accounts` ADD COLUMN `yueliao_id` text;
--> statement-breakpoint
CREATE UNIQUE INDEX `accounts_yueliao_id_unique` ON `accounts` (`yueliao_id`);
--> statement-breakpoint
ALTER TABLE `contacts` ADD COLUMN `yueliao_id` text;
