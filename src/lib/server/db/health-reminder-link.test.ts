import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, schema } from '#lib/server/db/index.js';

const C = 'c-hrl';
const U = 'u-hrl';

async function makeReminder(id: string) {
	await db.insert(schema.reminders).values({
		id,
		companionId: C,
		title: 'Vet checkup',
		type: 'vet',
		dueAt: new Date('2026-05-01T10:00:00Z'),
		loggedBy: U
	});
}

async function makeEvent(id: string, reminderId: string | null) {
	await db.insert(schema.healthEvents).values({
		id,
		companionId: C,
		type: 'vet_visit',
		title: 'Checkup',
		occurredAt: new Date('2026-05-01T10:00:00Z'),
		reminderId
	});
}

beforeAll(async () => {
	await db
		.insert(schema.users)
		.values({ id: U, username: 'hrl', displayName: 'Hrl', role: 'member' });
	await db.insert(schema.companions).values({ id: C, name: 'Ein' });
});

describe('health event reminder link', () => {
	it('deleting a linked reminder keeps the event and clears its link', async () => {
		await makeReminder('r-1');
		await makeEvent('e-1', 'r-1');
		await db.delete(schema.reminders).where(eq(schema.reminders.id, 'r-1'));
		const rows = await db
			.select()
			.from(schema.healthEvents)
			.where(eq(schema.healthEvents.id, 'e-1'));
		expect(rows).toHaveLength(1);
		expect(rows[0].reminderId).toBeNull();
	});

	it('two events cannot link the same reminder', async () => {
		await makeReminder('r-2');
		await makeEvent('e-2', 'r-2');
		await expect(makeEvent('e-3', 'r-2')).rejects.toThrow(/UNIQUE/);
	});

	it('unlinked events may coexist', async () => {
		await makeEvent('e-4', null);
		await makeEvent('e-5', null);
		const rows = await db
			.select()
			.from(schema.healthEvents)
			.where(eq(schema.healthEvents.id, 'e-5'));
		expect(rows).toHaveLength(1);
	});
});
