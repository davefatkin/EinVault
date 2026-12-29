UPDATE supplies SET category = 'medical'
WHERE id IN (SELECT supply_id FROM medications WHERE supply_id IS NOT NULL);
--> statement-breakpoint
-- archived_at holds the chosen date at UTC midnight, so its day is read in UTC.
INSERT INTO supply_purchase_companions (event_id, companion_id)
SELECT e.id, sc.companion_id
FROM supply_events e
JOIN supply_companions sc ON sc.supply_id = e.supply_id
JOIN companions c ON c.id = sc.companion_id
WHERE e.type = 'purchase' AND (c.is_active = 1 OR (c.archived_at IS NOT NULL
	AND date(c.archived_at, 'unixepoch') >= date(e.at, 'unixepoch', 'localtime')));
--> statement-breakpoint
INSERT INTO supply_purchase_companions (event_id, companion_id)
SELECT e.id, sc.companion_id
FROM supply_events e
JOIN supply_companions sc ON sc.supply_id = e.supply_id
WHERE e.type = 'purchase'
	AND NOT EXISTS (SELECT 1 FROM supply_purchase_companions p WHERE p.event_id = e.id);
