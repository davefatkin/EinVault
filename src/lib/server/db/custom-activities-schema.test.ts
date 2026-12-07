import { describe, it, expect, beforeEach } from 'vitest';
import { sql } from 'drizzle-orm';
import { db, schema } from '#lib/server/db/index.js';

const now = new Date();

function activity(id: string, name: string, archivedAt: Date | null = null) {
	return { id, name, createdAt: now, updatedAt: now, archivedAt };
}

describe('custom activities schema', () => {
	beforeEach(() => {
		db.delete(schema.dailyEvents).run();
		db.delete(schema.customActivities).run();
		db.delete(schema.companions).run();
	});

	it('rejects a second active name differing only in ASCII case', () => {
		db.insert(schema.customActivities).values(activity('a1', 'Scent Work')).run();
		expect(() =>
			db.insert(schema.customActivities).values(activity('a2', 'scent work')).run()
		).toThrow(/UNIQUE/);
	});

	it('allows an active name equal to an archived one', () => {
		db.insert(schema.customActivities)
			.values(activity('a1', 'Agility', now))
			.run();
		db.insert(schema.customActivities).values(activity('a2', 'agility')).run();
		expect(db.select().from(schema.customActivities).all()).toHaveLength(2);
	});

	it('blocks deleting an activity referenced by an entry', () => {
		db.insert(schema.companions)
			.values({ id: 'c1', name: 'Ein', species: 'dog' } as never)
			.run();
		db.insert(schema.customActivities).values(activity('a1', 'Scent work')).run();
		db.insert(schema.dailyEvents)
			.values({
				id: 'e1',
				companionId: 'c1',
				type: 'other',
				customActivityId: 'a1',
				loggedAt: now
			})
			.run();
		expect(() =>
			db
				.delete(schema.customActivities)
				.where(sql`id = 'a1'`)
				.run()
		).toThrow(/FOREIGN KEY/);
	});

	it('daily_events search trigger still indexes notes', () => {
		db.insert(schema.companions)
			.values({ id: 'c1', name: 'Ein', species: 'dog' } as never)
			.run();
		db.insert(schema.dailyEvents)
			.values({ id: 'e2', companionId: 'c1', type: 'walk', notes: 'zebra-trail', loggedAt: now })
			.run();
		const rows = db.all(
			sql`SELECT body FROM search_index WHERE entity_type = 'daily' AND entity_id = 'e2'`
		) as { body: string }[];
		expect(rows).toHaveLength(1);
		expect(rows[0].body).toBe('zebra-trail');
	});
});
