CREATE TABLE `call_captions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`room` text NOT NULL,
	`uid` text NOT NULL,
	`seq` integer NOT NULL,
	`who` text NOT NULL,
	`speaker_name` text DEFAULT '' NOT NULL,
	`original` text NOT NULL,
	`translation` text NOT NULL,
	`from_lang` text NOT NULL,
	`at_sec` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `call_captions_room_uid` ON `call_captions` (`room`, `uid`);
--> statement-breakpoint
CREATE INDEX `call_captions_room_seq` ON `call_captions` (`room`, `seq`);
