CREATE TABLE `custom_activities` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`links` text,
	`where_to_do` text,
	`created_by` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	`archived_at` integer,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `custom_activities_name_idx` ON `custom_activities` (`name`);--> statement-breakpoint
ALTER TABLE `daily_events` ADD `custom_activity_id` text REFERENCES custom_activities(id);