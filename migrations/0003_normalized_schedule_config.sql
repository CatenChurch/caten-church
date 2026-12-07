CREATE TABLE `schedule_events` (
	`year` integer NOT NULL,
	`date` text NOT NULL,
	`name` text NOT NULL,
	PRIMARY KEY(`year`, `date`),
	FOREIGN KEY (`year`) REFERENCES `schedule_years`(`year`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `schedule_extra_services` (
	`year` integer NOT NULL,
	`date` text NOT NULL,
	`name` text DEFAULT '' NOT NULL,
	`tags` text DEFAULT '[]' NOT NULL,
	`roles` text NOT NULL,
	`need_input` text DEFAULT '[]' NOT NULL,
	PRIMARY KEY(`year`, `date`),
	FOREIGN KEY (`year`) REFERENCES `schedule_years`(`year`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `schedule_fixed` (
	`year` integer NOT NULL,
	`date` text NOT NULL,
	`role` text NOT NULL,
	`names` text NOT NULL,
	PRIMARY KEY(`year`, `date`, `role`),
	FOREIGN KEY (`year`) REFERENCES `schedule_years`(`year`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `schedule_group_members` (
	`year` integer NOT NULL,
	`group_name` text NOT NULL,
	`person` text NOT NULL,
	`sort` integer NOT NULL,
	PRIMARY KEY(`year`, `group_name`, `person`),
	FOREIGN KEY (`year`) REFERENCES `schedule_years`(`year`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `schedule_groups` (
	`year` integer NOT NULL,
	`name` text NOT NULL,
	`sort` integer NOT NULL,
	PRIMARY KEY(`year`, `name`),
	FOREIGN KEY (`year`) REFERENCES `schedule_years`(`year`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `schedule_role_people` (
	`year` integer NOT NULL,
	`role` text NOT NULL,
	`kind` text NOT NULL,
	`member` text NOT NULL,
	`sort` integer NOT NULL,
	PRIMARY KEY(`year`, `role`, `kind`, `member`),
	FOREIGN KEY (`year`) REFERENCES `schedule_years`(`year`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `schedule_roles` (
	`year` integer NOT NULL,
	`name` text NOT NULL,
	`sort` integer NOT NULL,
	`count` integer DEFAULT 1 NOT NULL,
	`input` integer DEFAULT false NOT NULL,
	`weekly` integer DEFAULT true NOT NULL,
	PRIMARY KEY(`year`, `name`),
	FOREIGN KEY (`year`) REFERENCES `schedule_years`(`year`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `schedule_rules` (
	`year` integer NOT NULL,
	`id` text NOT NULL,
	`sort` integer NOT NULL,
	`text` text DEFAULT '' NOT NULL,
	`type` text NOT NULL,
	`hard` integer,
	`weight` real,
	`status` text DEFAULT 'active' NOT NULL,
	`params` text DEFAULT '{}' NOT NULL,
	`proposed_by` text DEFAULT '' NOT NULL,
	PRIMARY KEY(`year`, `id`),
	FOREIGN KEY (`year`) REFERENCES `schedule_years`(`year`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `schedule_unavailable` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`year` integer NOT NULL,
	`person` text NOT NULL,
	`when` text NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	FOREIGN KEY (`year`) REFERENCES `schedule_years`(`year`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `schedule_unavailable_year` ON `schedule_unavailable` (`year`);--> statement-breakpoint
ALTER TABLE `schedule_years` ADD `normalized_at` text;