CREATE TABLE `google_calendar_auth` (
	`id` integer PRIMARY KEY NOT NULL,
	`email` text NOT NULL,
	`refresh_token` text NOT NULL,
	`connected_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`connected_by` integer,
	FOREIGN KEY (`connected_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `schedule_calendar_events` (
	`year` integer NOT NULL,
	`date` text NOT NULL,
	`event_id` text NOT NULL,
	`hash` text NOT NULL,
	`synced_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`year`, `date`),
	FOREIGN KEY (`year`) REFERENCES `schedule_years`(`year`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `schedule_calendar_sync` (
	`year` integer PRIMARY KEY NOT NULL,
	`synced_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`summary` text NOT NULL,
	`pending` integer DEFAULT 0 NOT NULL,
	`missing` text,
	`error` text,
	FOREIGN KEY (`year`) REFERENCES `schedule_years`(`year`) ON UPDATE no action ON DELETE cascade
);
