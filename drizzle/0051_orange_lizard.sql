CREATE TABLE `custom_activity_documents` (
	`custom_activity_id` text NOT NULL,
	`document_id` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	PRIMARY KEY(`custom_activity_id`, `document_id`),
	FOREIGN KEY (`custom_activity_id`) REFERENCES `custom_activities`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade
);
