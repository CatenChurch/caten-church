CREATE TABLE `schedule_directory` (
	`name` text PRIMARY KEY NOT NULL,
	`email` text DEFAULT '' NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_by` text
);
