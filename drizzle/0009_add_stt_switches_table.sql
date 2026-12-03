CREATE TABLE `stt_switches` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`from_provider` text NOT NULL,
	`to_provider` text NOT NULL,
	`reason` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL
);
