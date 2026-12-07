CREATE TABLE `custom_activities` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`icon` text,
	`instructions` text,
	`has_duration` integer DEFAULT true NOT NULL,
	`created_by` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`archived_at` integer,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `custom_activities_name_active_idx` ON `custom_activities` (lower("name")) WHERE archived_at IS NULL;--> statement-breakpoint
ALTER TABLE `daily_events` ADD `custom_activity_id` text REFERENCES custom_activities(id) ON UPDATE no action ON DELETE restrict;--> statement-breakpoint
ALTER TABLE `quick_log_items` ADD `custom_activity_id` text REFERENCES custom_activities(id) ON UPDATE no action ON DELETE restrict;--> statement-breakpoint
ALTER TABLE `users` ADD `activity_time_weeks` integer;--> statement-breakpoint
ALTER TABLE `users` ADD `activity_time_hidden` text;