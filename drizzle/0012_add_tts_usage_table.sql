CREATE TABLE `tts_usage` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`lang` text NOT NULL,
	`chars` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL
);
