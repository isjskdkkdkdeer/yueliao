ALTER TABLE `calls` ADD COLUMN `connected` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
DELETE FROM `settings` WHERE `key` = 'profile_phone';
