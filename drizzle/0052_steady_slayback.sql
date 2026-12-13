ALTER TABLE `supplies` ADD `stocked_units` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `supply_events` ADD `adds_to_stock` integer DEFAULT false NOT NULL;