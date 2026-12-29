CREATE TABLE `expense_companions` (
	`expense_id` text NOT NULL,
	`companion_id` text NOT NULL,
	PRIMARY KEY(`expense_id`, `companion_id`),
	FOREIGN KEY (`expense_id`) REFERENCES `expenses`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`companion_id`) REFERENCES `companions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `expense_companion_companion_idx` ON `expense_companions` (`companion_id`);--> statement-breakpoint
CREATE TABLE `expense_lines` (
	`id` text PRIMARY KEY NOT NULL,
	`expense_id` text NOT NULL,
	`category` text NOT NULL,
	`amount_minor` integer NOT NULL,
	`position` integer NOT NULL,
	FOREIGN KEY (`expense_id`) REFERENCES `expenses`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "expense_line_amount_positive" CHECK(amount_minor > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `expense_line_category_uniq` ON `expense_lines` (`expense_id`,`category`);--> statement-breakpoint
CREATE TABLE `expenses` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text,
	`merchant` text,
	`spent_on` text NOT NULL,
	`currency` text NOT NULL,
	`document_id` text,
	`health_event_id` text,
	`note` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`created_by` text,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`health_event_id`) REFERENCES `health_events`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `expense_spent_on_idx` ON `expenses` (`spent_on`);--> statement-breakpoint
CREATE INDEX `expense_document_idx` ON `expenses` (`document_id`);--> statement-breakpoint
CREATE INDEX `expense_health_event_idx` ON `expenses` (`health_event_id`);--> statement-breakpoint
CREATE TABLE `supply_purchase_companions` (
	`event_id` text NOT NULL,
	`companion_id` text NOT NULL,
	PRIMARY KEY(`event_id`, `companion_id`),
	FOREIGN KEY (`event_id`) REFERENCES `supply_events`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`companion_id`) REFERENCES `companions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `supply_purchase_companion_companion_idx` ON `supply_purchase_companions` (`companion_id`);--> statement-breakpoint
ALTER TABLE `supplies` ADD `category` text DEFAULT 'other' NOT NULL;