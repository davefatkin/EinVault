import type Database from 'better-sqlite3';

// Migration 0054 gave every purchase its pets, but it runs once. A version from
// before it, run on the same database later, logs purchases without any, and
// Spending leaves those out.
const MISSING = `
	FROM supply_events e
	JOIN supply_companions sc ON sc.supply_id = e.supply_id
	JOIN companions c ON c.id = sc.companion_id
	WHERE e.type = 'purchase'
		AND NOT EXISTS (SELECT 1 FROM supply_purchase_companions p WHERE p.event_id = e.id)`;

/**
 * Gives pets to purchases that have none, by the rule of migration 0054: the
 * linked pets that are active or were archived no earlier than the purchase's
 * local day, or every linked pet when that leaves nobody. Purchases that have
 * pets are left alone, whatever the supply is linked to now. Runs on every
 * start, and writes only when there is something to repair. One statement, so
 * it applies as a whole or not at all.
 */
export function repairPurchasePets(sqlite: Database.Database): void {
	const table = sqlite.prepare(
		"SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'supply_purchase_companions'"
	);
	if (!table.get() || !sqlite.prepare(`SELECT 1 ${MISSING} LIMIT 1`).get()) return;
	// archived_at holds the chosen date at UTC midnight, so its day is read in UTC.
	sqlite.exec(`
		INSERT INTO supply_purchase_companions (event_id, companion_id)
		SELECT event_id, companion_id FROM (
			SELECT event_id, companion_id, present, max(present) OVER (PARTITION BY event_id) AS any_present
			FROM (
				SELECT e.id AS event_id, c.id AS companion_id,
					c.is_active = 1 OR (c.archived_at IS NOT NULL
						AND date(c.archived_at, 'unixepoch') >= date(e.at, 'unixepoch', 'localtime')) AS present
				${MISSING}
			)
		)
		WHERE present = any_present`);
}
