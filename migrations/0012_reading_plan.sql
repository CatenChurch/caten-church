CREATE TABLE `reading_members` (
	`year` integer NOT NULL,
	`user_id` integer NOT NULL,
	`display_name` text NOT NULL,
	`goal` text DEFAULT 'all' NOT NULL,
	`is_public` integer DEFAULT true NOT NULL,
	`ot` text NOT NULL,
	`nt` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`year`, `user_id`),
	FOREIGN KEY (`year`) REFERENCES `reading_plans`(`year`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `reading_members_user` ON `reading_members` (`user_id`);--> statement-breakpoint
CREATE TABLE `reading_plans` (
	`year` integer PRIMARY KEY NOT NULL,
	`readings` text NOT NULL,
	`updated_by` integer,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`updated_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
