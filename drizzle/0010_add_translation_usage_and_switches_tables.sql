CREATE TABLE `translation_usage` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`channel` text NOT NULL,
	`chars` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `translation_switches` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`from_channel` text NOT NULL,
	`to_channel` text NOT NULL,
	`reason` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL
);
