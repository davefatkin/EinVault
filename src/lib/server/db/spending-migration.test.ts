import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { DRIZZLE_DIR, migrateThrough } from './migrate-through';

// Timestamps are stored in seconds. Local noon keeps the local day stable in any time zone.
const noon = (month: number, day: number) => new Date(2026, month - 1, day, 12).getTime() / 1000;

function open() {
	const sqlite = new Database(':memory:');
	sqlite.pragma('foreign_keys = ON');
	return sqlite;
}

const local = (day: number, hour: number) => new Date(2026, 5, day, hour, 30).getTime() / 1000;

const count = (sqlite: Database.Database, table: string) =>
	(sqlite.prepare(`SELECT count(*) n FROM ${table}`).get() as { n: number }).n;

describe('spending migration', () => {
	it('backfills supply categories and purchase pets', () => {
		const sqlite = open();
		migrateThrough(sqlite, '0052_steady_slayback');
		sqlite.exec(`
			INSERT INTO companions (id, name) VALUES ('c1', 'Rex');
			INSERT INTO companions (id, name, is_active, archived_at)
				VALUES ('c2', 'Mia', 0, ${Date.UTC(2026, 5, 10) / 1000});
			INSERT INTO companions (id, name, is_active) VALUES ('c3', 'Ash', 0);
			INSERT INTO supplies (id, name, kind) VALUES ('s1', 'Tablets', 'counted');
			INSERT INTO supplies (id, name, kind) VALUES ('s2', 'Litter', 'counted');
			INSERT INTO supply_companions VALUES ('s1', 'c1'), ('s1', 'c2'), ('s1', 'c3'), ('s2', 'c2');
			INSERT INTO medications (id, companion_id, name, started_on, supply_id)
				VALUES ('m1', 'c1', 'Pill', '2026-06-01', 's1');
			INSERT INTO supply_events (id, supply_id, type, at) VALUES
				('e1', 's1', 'purchase', ${noon(6, 9)}),
				('e2', 's1', 'purchase', ${noon(6, 10)}),
				('e3', 's1', 'purchase', ${noon(6, 11)}),
				('e4', 's2', 'purchase', ${noon(7, 1)}),
				('e5', 's1', 'purchase', ${local(10, 23)}),
				('e6', 's1', 'purchase', ${local(11, 0)}),
				('u1', 's1', 'use', ${noon(6, 9)});
		`);

		migrate(drizzle(sqlite), { migrationsFolder: DRIZZLE_DIR });

		const category = (id: string) =>
			(sqlite.prepare('SELECT category FROM supplies WHERE id = ?').get(id) as { category: string })
				.category;
		const pets = (eventId: string) =>
			sqlite
				.prepare(
					'SELECT companion_id FROM supply_purchase_companions WHERE event_id = ? ORDER BY companion_id'
				)
				.pluck()
				.all(eventId);
		expect(category('s1')).toBe('medical');
		expect(category('s2')).toBe('other');
		expect(pets('e1')).toEqual(['c1', 'c2']);
		expect(pets('e2')).toEqual(['c1', 'c2']); // archived that same day still counts
		expect(pets('e3')).toEqual(['c1']);
		expect(pets('e4')).toEqual(['c2']); // nobody left, so all linked pets
		// Either side of local midnight: the purchase day is the local one.
		expect(pets('e5')).toEqual(['c1', 'c2']);
		expect(pets('e6')).toEqual(['c1']);
		expect(pets('u1')).toEqual([]);
		sqlite.close();
	});

	it('keeps the supply search triggers and applies the expense delete rules', () => {
		const sqlite = open();
		migrate(drizzle(sqlite), { migrationsFolder: DRIZZLE_DIR });
		const triggers = sqlite
			.prepare(
				"SELECT name FROM sqlite_master WHERE type = 'trigger' AND name GLOB 'search_supply_*' ORDER BY name"
			)
			.pluck()
			.all();
		expect(triggers).toEqual([
			'search_supply_ad',
			'search_supply_ai',
			'search_supply_au',
			'search_supply_link_ad',
			'search_supply_link_ai',
			'search_supply_link_au'
		]);

		sqlite.exec(`
			INSERT INTO users (id, username, display_name) VALUES ('u1', 'sam', 'Sam');
			INSERT INTO companions (id, name) VALUES ('c1', 'Rex');
			INSERT INTO documents (id, companion_id, filename, storage_key, title, mime_type)
				VALUES ('d1', 'c1', 'd1.pdf', 'k', 'Receipt', 'application/pdf');
			INSERT INTO health_events (id, companion_id, type, title, occurred_at)
				VALUES ('h1', 'c1', 'vet_visit', 'Checkup', 0);
			INSERT INTO expenses (id, spent_on, currency, document_id, health_event_id, created_by)
				VALUES ('x1', '2026-06-09', 'USD', 'd1', 'h1', 'u1');
			INSERT INTO expense_lines (id, expense_id, category, amount_minor, position)
				VALUES ('l1', 'x1', 'food', 100, 0);
			INSERT INTO expense_companions (expense_id, companion_id) VALUES ('x1', 'c1');
			INSERT INTO supplies (id, name, kind) VALUES ('s1', 'Tablets', 'counted');
			INSERT INTO supply_events (id, supply_id, type, at) VALUES ('e1', 's1', 'purchase', 0);
			INSERT INTO supply_purchase_companions (event_id, companion_id) VALUES ('e1', 'c1');
		`);

		expect(() =>
			sqlite.exec(
				"INSERT INTO expense_lines (id, expense_id, category, amount_minor, position) VALUES ('l2','x1','food',50,1)"
			)
		).toThrow(/UNIQUE/);
		for (const amount of [0, -1])
			expect(() =>
				sqlite.exec(
					`INSERT INTO expense_lines (id, expense_id, category, amount_minor, position) VALUES ('l3','x1','toys',${amount},1)`
				)
			).toThrow(/CHECK/);

		sqlite.exec(
			"DELETE FROM documents WHERE id = 'd1'; DELETE FROM health_events WHERE id = 'h1'; DELETE FROM users WHERE id = 'u1'"
		);
		expect(
			sqlite.prepare('SELECT document_id, health_event_id, created_by FROM expenses').get()
		).toEqual({ document_id: null, health_event_id: null, created_by: null });

		sqlite.exec("DELETE FROM expenses WHERE id = 'x1'");
		expect(count(sqlite, 'expense_lines')).toBe(0);
		expect(count(sqlite, 'expense_companions')).toBe(0);

		sqlite.exec("DELETE FROM supply_events WHERE id = 'e1'");
		expect(count(sqlite, 'supply_purchase_companions')).toBe(0);
		sqlite.close();
	});
});
