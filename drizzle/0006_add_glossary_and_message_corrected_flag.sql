CREATE TABLE `glossary` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`zh` text NOT NULL,
	`vi` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `messages` ADD COLUMN `corrected` integer DEFAULT 0 NOT NULL;
