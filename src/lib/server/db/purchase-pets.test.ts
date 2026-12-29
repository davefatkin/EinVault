import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { DRIZZLE_DIR, migrateThrough } from './migrate-through';
import { repairPurchasePets } from './purchase-pets';

const at = (month: number, day: number, hour = 12) =>
	new Date(2026, month - 1, day, hour, 30).getTime() / 1000;

function migrated() {
	const sqlite = new Database(':memory:');
	sqlite.pragma('foreign_keys = ON');
	migrate(drizzle(sqlite), { migrationsFolder: DRIZZLE_DIR });
	return sqlite;
}

/** A purchase as version 1.19 writes it: these columns and no pets. */
function purchase(sqlite: Database.Database, id: string, supplyId: string, when: number) {
	sqlite
		.prepare(
			`INSERT INTO supply_events (id, supply_id, type, at, quantity_delta, adds_to_stock,
				companion_id, cost_minor, currency, document_id, note, created_by)
			VALUES (?, ?, 'purchase', ?, 10, 0, NULL, 1250, 'USD', NULL, NULL, 'u1')`
		)
		.run(id, supplyId, when);
}

const rows = (sqlite: Database.Database) =>
	sqlite
		.prepare(
			"SELECT event_id || ' ' || companion_id FROM supply_purchase_companions ORDER BY event_id, companion_id"
		)
		.pluck()
		.all();

describe('repairPurchasePets', () => {
	it('gives pets to purchases that have none, by who was there that day', () => {
		const sqlite = migrated();
		// Ann and Bo are active; Mia was archived on June 10, Ash without a date.
		sqlite.exec(`
			INSERT INTO users (id, username, display_name) VALUES ('u1', 'sam', 'Sam');
			INSERT INTO companions (id, name) VALUES ('ann', 'Ann'), ('bo', 'Bo');
			INSERT INTO companions (id, name, is_active, archived_at)
				VALUES ('mia', 'Mia', 0, ${Date.UTC(2026, 5, 10) / 1000}), ('ash', 'Ash', 0, NULL);
			INSERT INTO supplies (id, name, kind) VALUES
				('shared', 'Food', 'counted'), ('old', 'Litter', 'counted'), ('loose', 'Bags', 'counted');
			INSERT INTO supply_companions VALUES
				('shared', 'ann'), ('shared', 'bo'), ('shared', 'mia'), ('shared', 'ash'),
				('old', 'mia'), ('old', 'ash');
		`);
		purchase(sqlite, 'e1-recorded', 'shared', at(6, 1));
		sqlite.exec("INSERT INTO supply_purchase_companions VALUES ('e1-recorded', 'ann')");
		purchase(sqlite, 'e2-before', 'shared', at(6, 9));
		purchase(sqlite, 'e3-same-day', 'shared', at(6, 10, 23));
		purchase(sqlite, 'e4-after', 'shared', at(6, 11, 0));
		purchase(sqlite, 'e5-nobody-left', 'old', at(7, 1));
		purchase(sqlite, 'e6-no-links', 'loose', at(7, 1));
		sqlite.exec(
			`INSERT INTO supply_events (id, supply_id, type, at, quantity_delta) VALUES ('e7-use', 'shared', 'use', ${at(6, 9)}, -1)`
		);

		repairPurchasePets(sqlite);
		const repaired = [
			'e1-recorded ann', // bought for Ann alone, though more pets are linked now
			'e2-before ann',
			'e2-before bo',
			'e2-before mia',
			'e3-same-day ann',
			'e3-same-day bo',
			'e3-same-day mia',
			'e4-after ann',
			'e4-after bo',
			'e5-nobody-left ash',
			'e5-nobody-left mia'
		];
		expect(rows(sqlite)).toEqual(repaired);

		// Nothing left to do, even once the links have changed.
		sqlite.exec("DELETE FROM supply_companions WHERE supply_id = 'shared' AND companion_id = 'bo'");
		const { changes } = sqlite.prepare('SELECT total_changes() AS changes').get() as {
			changes: number;
		};
		repairPurchasePets(sqlite);
		expect(rows(sqlite)).toEqual(repaired);
		expect(sqlite.prepare('SELECT total_changes() AS changes').get()).toEqual({ changes });
		sqlite.close();
	});

	it('does nothing on a database without the tables', () => {
		const empty = new Database(':memory:');
		expect(() => repairPurchasePets(empty)).not.toThrow();
		empty.close();

		const before = new Database(':memory:');
		migrateThrough(before, '0052_steady_slayback');
		expect(() => repairPurchasePets(before)).not.toThrow();
		before.close();
	});
});

describe('opening the database', () => {
	it('repairs purchases logged by an older version in between', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'einvault-repair-'));
		const file = join(dir, 'einvault.db');
		try {
			const sqlite = new Database(file);
			migrate(drizzle(sqlite), { migrationsFolder: DRIZZLE_DIR });
			sqlite.exec(`
				INSERT INTO users (id, username, display_name) VALUES ('u1', 'sam', 'Sam');
				INSERT INTO companions (id, name) VALUES ('ann', 'Ann');
				INSERT INTO supplies (id, name, kind) VALUES ('food', 'Food', 'counted');
				INSERT INTO supply_companions VALUES ('food', 'ann');
			`);
			purchase(sqlite, 'e1', 'food', at(6, 1));
			sqlite.close();

			vi.stubEnv('DATABASE_URL', file);
			vi.resetModules();
			const { db, schema } = await import('./index');
			expect(await db.select().from(schema.supplyPurchaseCompanions)).toEqual([
				{ eventId: 'e1', companionId: 'ann' }
			]);
			db.$client.close();
		} finally {
			vi.unstubAllEnvs();
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
