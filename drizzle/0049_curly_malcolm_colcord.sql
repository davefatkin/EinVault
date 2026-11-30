CREATE TABLE `quick_log_items` (
	`id` text PRIMARY KEY NOT NULL,
	`quick_log_id` text NOT NULL,
	`position` integer NOT NULL,
	`kind` text NOT NULL,
	`type` text,
	`subtypes` text,
	`duration_minutes` integer,
	`note` text,
	`medication_id` text,
	FOREIGN KEY (`quick_log_id`) REFERENCES `quick_logs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`medication_id`) REFERENCES `medications`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `quick_log_item_log_idx` ON `quick_log_items` (`quick_log_id`,`position`);
--> statement-breakpoint
INSERT INTO `quick_log_items` (`id`, `quick_log_id`, `position`, `kind`, `type`, `subtypes`, `duration_minutes`, `note`) SELECT lower(hex(randomblob(8))), `id`, 0, 'activity', `type`, `subtypes`, `duration_minutes`, `note` FROM `quick_logs`;
