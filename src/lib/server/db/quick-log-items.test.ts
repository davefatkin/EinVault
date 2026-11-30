import { describe, it, expect, beforeAll } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { db, schema } from '#lib/server/db/index.js';
import { DRIZZLE_DIR } from './migrate-through';

const U = 'u-qli';
const C = 'c-qli';

beforeAll(async () => {
	await db
		.insert(schema.users)
		.values({ id: U, username: 'qli', displayName: 'Qli', role: 'member' });
	await db.insert(schema.companions).values({ id: C, name: 'Ein' });
});

function copyStatement(): string {
	const file = readdirSync(DRIZZLE_DIR)
		.filter((f) => f.endsWith('.sql'))
		.map((f) => readFileSync(join(DRIZZLE_DIR, f), 'utf8'))
		.find(
			(s) =>
				s.includes('INSERT INTO `quick_log_items`') || s.includes('INSERT INTO quick_log_items')
		);
	if (!file) throw new Error('quick_log_items copy statement not found');
	const stmt = file
		.split('--> statement-breakpoint')
		.find((s) => /INSERT INTO\s+`?quick_log_items/.test(s));
	return stmt!.trim();
}

describe('quick_log_items', () => {
	it('migration copies each quick log into one activity item', async () => {
		await db.insert(schema.quickLogs).values([
			{
				id: 'ql-walk',
				userId: U,
				name: 'Walk',
				type: 'walk',
				durationMinutes: 30,
				subtypes: ['park', 'long'],
				note: null
			},
			{ id: 'ql-meal', userId: U, name: 'Meal', type: 'meal', note: 'Kibble' }
		]);
		await db.run(sql.raw(copyStatement()));

		const walk = await db
			.select()
			.from(schema.quickLogItems)
			.where(eq(schema.quickLogItems.quickLogId, 'ql-walk'));
		expect(walk).toHaveLength(1);
		expect(walk[0]).toMatchObject({
			position: 0,
			kind: 'activity',
			type: 'walk',
			subtypes: ['park', 'long'],
			durationMinutes: 30,
			note: null,
			medicationId: null
		});
		const meal = await db
			.select()
			.from(schema.quickLogItems)
			.where(eq(schema.quickLogItems.quickLogId, 'ql-meal'));
		expect(meal).toHaveLength(1);
		expect(meal[0]).toMatchObject({
			position: 0,
			kind: 'activity',
			type: 'meal',
			subtypes: null,
			durationMinutes: null,
			note: 'Kibble'
		});
	});

	it('deleting a medication deletes its dose items', async () => {
		await db.insert(schema.medications).values({
			id: 'm-qli',
			companionId: C,
			name: 'Pill',
			startedOn: '2026-01-01'
		});
		await db
			.insert(schema.quickLogs)
			.values({ id: 'ql-dose', userId: U, name: 'Dose', type: 'meal' });
		await db.insert(schema.quickLogItems).values({
			id: 'qli-dose',
			quickLogId: 'ql-dose',
			position: 0,
			kind: 'dose',
			medicationId: 'm-qli'
		});
		await db.delete(schema.medications).where(eq(schema.medications.id, 'm-qli'));
		const rows = await db
			.select()
			.from(schema.quickLogItems)
			.where(eq(schema.quickLogItems.id, 'qli-dose'));
		expect(rows).toHaveLength(0);
	});

	it('deleting a quick log deletes its items', async () => {
		await db.delete(schema.quickLogs).where(eq(schema.quickLogs.id, 'ql-walk'));
		const rows = await db
			.select()
			.from(schema.quickLogItems)
			.where(eq(schema.quickLogItems.quickLogId, 'ql-walk'));
		expect(rows).toHaveLength(0);
	});
});
