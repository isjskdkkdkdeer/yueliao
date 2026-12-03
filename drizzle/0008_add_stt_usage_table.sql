CREATE TABLE `stt_usage` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`provider` text DEFAULT 'deepgram' NOT NULL,
	`purpose` text NOT NULL,
	`lang` text NOT NULL,
	`audio_seconds` real DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL
);
