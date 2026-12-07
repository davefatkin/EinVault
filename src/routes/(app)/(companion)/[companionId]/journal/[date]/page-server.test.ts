import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, schema } from '#lib/server/db/index.js';
import { actions, load } from './+page.server';

// Regression coverage for a task-6 review finding: addActivity must keep
// inserting for the primary companion even when it's archived (the journal
// page for an archived companion is still reachable for backfilling), while
// still enforcing the species rule. This exercises the actual route action
// (not just the extracted helper) because the archived-primary behavior
// lives in the action's own target-id computation, not in a shared helper.
describe('addActivity (route action)', () => {
	const companionId = 'ps-archived-primary';
	const userId = 'ps-member';

	beforeAll(async () => {
		await db.insert(schema.users).values({
			id: userId,
			username: userId,
			displayName: 'Member',
			role: 'member'
		} as typeof schema.users.$inferInsert);
		await db.insert(schema.companions).values({
			id: companionId,
			name: 'Old Dog',
			species: 'dog',
			isActive: false
		} as typeof schema.companions.$inferInsert);
	});

	function event(formEntries: [string, string][]) {
		const form = new FormData();
		for (const [k, v] of formEntries) form.append(k, v);
		return {
			params: { companionId, date: '2026-01-01' },
			request: { formData: async () => form },
			locals: { user: { id: userId, role: 'member' as const }, locale: 'en' as const }
		} as Parameters<typeof actions.addActivity>[0];
	}

	it('still inserts a row for an archived primary companion', async () => {
		const result = await actions.addActivity(event([['type', 'walk']]));
		expect(result).toEqual({ addSuccess: true });

		const rows = await db.query.dailyEvents.findMany({
			where: eq(schema.dailyEvents.companionId, companionId)
		});
		expect(rows).toHaveLength(1);
		expect(rows[0].type).toBe('walk');
	});

	it('still rejects a type the archived primary’s species cannot have', async () => {
		const result = await actions.addActivity(event([['type', 'litter']]));
		expect(result).toMatchObject({ status: 400 });

		const rows = await db.query.dailyEvents.findMany({
			where: eq(schema.dailyEvents.companionId, companionId)
		});
		// still just the one row from the previous test — nothing written
		expect(rows).toHaveLength(1);
	});
});

// #344: the day's activity list must follow when the activity happened
// (loggedAt), not when it was entered. A backdated entry is created after
// the entries it precedes.
describe('load activity order', () => {
	const companionId = 'ps-order';

	beforeAll(async () => {
		await db.insert(schema.companions).values({
			id: companionId,
			name: 'Order Dog',
			species: 'dog'
		} as typeof schema.companions.$inferInsert);
		await db.insert(schema.dailyEvents).values([
			{
				id: 'ps-order-late',
				companionId,
				type: 'bathroom',
				loggedAt: new Date(2026, 0, 1, 9, 50),
				createdAt: new Date(2026, 0, 1, 9, 50)
			},
			{
				id: 'ps-order-backdated',
				companionId,
				type: 'walk',
				loggedAt: new Date(2026, 0, 1, 8, 55),
				createdAt: new Date(2026, 0, 1, 10, 0)
			}
		]);
	});

	it('orders the day by loggedAt, newest first', async () => {
		const data = (await load({
			params: { companionId, date: '2026-01-01' },
			locals: { user: { id: 'ps-member', role: 'member' }, locale: 'en' },
			parent: async () => ({ companion: { id: companionId } })
		} as unknown as Parameters<typeof load>[0])) as { dailyEvents: { id: string }[] };

		expect(data.dailyEvents.map((e) => e.id)).toEqual(['ps-order-late', 'ps-order-backdated']);
	});
});

describe('load health records', () => {
	const companionId = 'ps-items';

	beforeAll(async () => {
		await db.insert(schema.companions).values({
			id: companionId,
			name: 'Items Dog',
			species: 'dog'
		} as typeof schema.companions.$inferInsert);
		await db.insert(schema.healthEvents).values({
			id: 'ps-items-health',
			companionId,
			type: 'vaccination',
			title: 'Rabies booster',
			occurredAt: new Date(2026, 0, 2, 12, 0)
		});
		await db.insert(schema.weightEntries).values({
			id: 'ps-items-other-day',
			companionId,
			weight: 20,
			unit: 'kg',
			recordedAt: new Date(2026, 0, 3, 12, 0)
		});
	});

	const loadDate = async (date: string) =>
		(await load({
			params: { companionId, date },
			locals: { user: { id: 'ps-member', role: 'member' }, locale: 'en' },
			parent: async () => ({ companion: { id: companionId } })
		} as unknown as Parameters<typeof load>[0])) as { dayItems: Record<string, unknown>[] };

	it("returns only that date's items, with display fields only", async () => {
		const data = await loadDate('2026-01-02');
		expect(data.dayItems).toHaveLength(1);
		expect(data.dayItems[0]).toMatchObject({ kind: 'health', id: 'ps-items-health' });
		expect(Object.keys(data.dayItems[0]).sort()).toEqual(
			[
				'at',
				'documents',
				'fromLink',
				'id',
				'journalDates',
				'kind',
				'linkedHere',
				'logger',
				'notes',
				'title',
				'type',
				'vetClinic',
				'vetName'
			].sort()
		);
	});

	it('returns an empty list for a day without items', async () => {
		expect((await loadDate('2026-01-05')).dayItems).toEqual([]);
	});
});

describe('linkHealth / unlinkHealth actions', () => {
	const active = 'ps-link-active';
	const archived = 'ps-link-archived';

	beforeAll(async () => {
		await db.insert(schema.companions).values([
			{ id: active, name: 'Active', species: 'dog' },
			{ id: archived, name: 'Archived', species: 'dog', isActive: false }
		] as (typeof schema.companions.$inferInsert)[]);
		await db.insert(schema.healthEvents).values([
			{
				id: 'ps-link-ev',
				companionId: active,
				type: 'vet_visit',
				title: 'V',
				occurredAt: new Date(2026, 0, 1, 12)
			},
			{
				id: 'ps-link-ev-arch',
				companionId: archived,
				type: 'vet_visit',
				title: 'A',
				occurredAt: new Date(2026, 0, 1, 12)
			}
		]);
	});

	const call = (
		action: 'linkHealth' | 'unlinkHealth',
		companionId: string,
		date: string,
		id: string
	) => {
		const form = new FormData();
		form.set('healthEventId', id);
		return actions[action]({
			params: { companionId, date },
			request: { formData: async () => form },
			locals: { user: { id: 'ps-member', role: 'member' as const }, locale: 'en' as const }
		} as Parameters<typeof actions.linkHealth>[0]);
	};

	it('links, maps errors to status codes, and unlinks', async () => {
		expect(await call('linkHealth', active, '2026-01-10', 'ps-link-ev')).toEqual({
			linkSuccess: true
		});
		expect(await call('linkHealth', active, '2026-01-10', 'ps-link-ev-arch')).toMatchObject({
			status: 404
		});
		expect(await call('linkHealth', active, '2026-01-01', 'ps-link-ev')).toMatchObject({
			status: 400
		});
		expect(await call('linkHealth', active, 'not-a-date', 'ps-link-ev')).toMatchObject({
			status: 400
		});
		expect(await call('unlinkHealth', active, '2026-01-10', 'ps-link-ev')).toEqual({
			unlinkSuccess: true
		});
	});

	it('rejects archived companions with 403', async () => {
		expect(await call('linkHealth', archived, '2026-01-10', 'ps-link-ev-arch')).toMatchObject({
			status: 403
		});
		expect(await call('unlinkHealth', archived, '2026-01-10', 'ps-link-ev-arch')).toMatchObject({
			status: 403
		});
	});

	it('load returns linkableHealthEvents, empty for archived companions', async () => {
		const loadFor = async (companionId: string, isActive: boolean) =>
			(await load({
				params: { companionId, date: '2026-01-20' },
				locals: { user: { id: 'ps-member', role: 'member' }, locale: 'en' },
				parent: async () => ({ companion: { id: companionId, isActive } })
			} as unknown as Parameters<typeof load>[0])) as { linkableHealthEvents: { id: string }[] };
		expect((await loadFor(active, true)).linkableHealthEvents.map((e) => e.id)).toEqual([
			'ps-link-ev'
		]);
		expect((await loadFor(archived, false)).linkableHealthEvents).toEqual([]);
	});
});

describe('addHealth / addWeight actions', () => {
	const active = 'ps-add-active';
	const archived = 'ps-add-archived';

	beforeAll(async () => {
		await db.insert(schema.companions).values([
			{ id: active, name: 'Active', species: 'dog', weightUnit: 'kg' },
			{ id: archived, name: 'Archived', species: 'dog', isActive: false }
		] as (typeof schema.companions.$inferInsert)[]);
	});

	const call = (
		action: 'addHealth' | 'addWeight',
		companionId: string,
		date: string,
		fields: Record<string, string>
	) => {
		const form = new FormData();
		for (const [k, v] of Object.entries(fields)) form.set(k, v);
		return actions[action]({
			params: { companionId, date },
			request: { formData: async () => form },
			locals: { user: { id: 'ps-member', role: 'member' as const }, locale: 'en' as const }
		} as Parameters<typeof actions.addHealth>[0]);
	};

	const linksFor = (healthEventId: string) =>
		db.query.journalEntryHealthEvents.findMany({
			where: eq(schema.journalEntryHealthEvents.healthEventId, healthEventId),
			with: { entry: { columns: { date: true } } }
		});

	it('creates a same-day event without a link', async () => {
		const result = (await call('addHealth', active, '2026-02-10', {
			title: 'Same day',
			type: 'vet_visit',
			occurredAt: new Date(2026, 1, 10, 12).toISOString()
		})) as { healthEventId: string; day: string; reminderUrl: string | null };
		expect(result).toMatchObject({ day: '2026-02-10', reminderUrl: null });
		expect(await linksFor(result.healthEventId)).toEqual([]);
	});

	it('links an event dated another day to this day', async () => {
		const result = (await call('addHealth', active, '2026-02-10', {
			title: 'Earlier',
			type: 'vet_visit',
			occurredAt: new Date(2026, 1, 3, 9).toISOString()
		})) as { healthEventId: string; day: string };
		expect(result.day).toBe('2026-02-03');
		const links = await linksFor(result.healthEventId);
		expect(links.map((l) => l.entry.date)).toEqual(['2026-02-10']);
	});

	it('returns the reminder URL instead of redirecting', async () => {
		const result = (await call('addHealth', active, '2026-02-10', {
			title: 'Shot',
			type: 'vaccination',
			occurredAt: new Date(2026, 1, 10, 12).toISOString(),
			andReminder: '1'
		})) as { reminderUrl: string };
		expect(result.reminderUrl).toMatch(new RegExp(`^/${active}/reminders\\?new=1`));
	});

	it('rejects bad input, bad dates and archived companions', async () => {
		expect(
			await call('addHealth', active, '2026-02-10', { title: '', type: 'vet_visit' })
		).toMatchObject({
			status: 400,
			data: { healthError: 'Title and a valid type are required.' }
		});
		expect(
			await call('addHealth', active, 'not-a-date', { title: 'T', type: 'vet_visit' })
		).toMatchObject({ status: 400 });
		expect(
			await call('addHealth', archived, '2026-02-10', { title: 'T', type: 'vet_visit' })
		).toMatchObject({ status: 403 });
		expect(await call('addWeight', archived, '2026-02-10', { weight: '3' })).toMatchObject({
			status: 403
		});
	});

	it('creates a weight with the companion default unit', async () => {
		expect(
			await call('addWeight', active, '2026-02-10', {
				weight: '12.5',
				recordedAt: new Date(2026, 1, 10, 12).toISOString()
			})
		).toEqual({ weightSuccess: true });
		const rows = await db.query.weightEntries.findMany({
			where: eq(schema.weightEntries.companionId, active)
		});
		expect(rows.map((r) => [r.weight, r.unit])).toEqual([[12.5, 'kg']]);
		expect(await call('addWeight', active, '2026-02-10', { weight: '0' })).toMatchObject({
			status: 400,
			data: { weightError: 'Valid weight is required.' }
		});
	});
});

describe('load attachableDocuments', () => {
	const companionId = 'ps-attach';

	beforeAll(async () => {
		await db.insert(schema.companions).values({
			id: companionId,
			name: 'Attach Dog',
			species: 'dog'
		} as typeof schema.companions.$inferInsert);
		await db.insert(schema.healthEvents).values({
			id: 'ps-attach-ev',
			companionId,
			type: 'vet_visit',
			title: 'Visit',
			occurredAt: new Date(2026, 0, 2, 12)
		});
		const doc = (id: string, documentDate: string, healthEventId: string | null = null) => ({
			id,
			companionId,
			healthEventId,
			filename: `${id}.pdf`,
			provider: 'local',
			storageKey: `documents/${companionId}/${id}.pdf`,
			title: id,
			category: 'invoice' as const,
			documentDate,
			mimeType: 'application/pdf'
		});
		await db
			.insert(schema.documents)
			.values([
				doc('ps-attach-old', '2026-01-01'),
				doc('ps-attach-new', '2026-01-05'),
				doc('ps-attach-taken', '2026-01-03', 'ps-attach-ev')
			] as (typeof schema.documents.$inferInsert)[]);
	});

	const loadFor = async (isActive: boolean) =>
		(await load({
			params: { companionId, date: '2026-01-10' },
			locals: { user: { id: 'ps-member', role: 'member' }, locale: 'en' },
			parent: async () => ({ companion: { id: companionId, isActive } })
		} as unknown as Parameters<typeof load>[0])) as {
			attachableDocuments: Record<string, unknown>[];
		};

	it('lists unattached documents newest first, display fields only', async () => {
		const docs = (await loadFor(true)).attachableDocuments;
		expect(docs).toEqual([
			{ id: 'ps-attach-new', title: 'ps-attach-new', date: '2026-01-05', category: 'invoice' },
			{ id: 'ps-attach-old', title: 'ps-attach-old', date: '2026-01-01', category: 'invoice' }
		]);
	});

	it('is empty for an archived companion', async () => {
		expect((await loadFor(false)).attachableDocuments).toEqual([]);
	});
});

describe('custom activities (route actions)', () => {
	const companionId = 'ps-custom';
	const userId = 'ps-custom-member';
	const now = new Date();

	beforeAll(async () => {
		await db.insert(schema.users).values({
			id: userId,
			username: userId,
			displayName: 'Member',
			role: 'member'
		} as typeof schema.users.$inferInsert);
		await db.insert(schema.companions).values({
			id: companionId,
			name: 'Custom Dog',
			species: 'dog'
		} as typeof schema.companions.$inferInsert);
		await db.insert(schema.customActivities).values([
			{ id: 'ps-timed', name: 'Scent work', hasDuration: true, createdAt: now, updatedAt: now },
			{ id: 'ps-untimed', name: 'Grooming', hasDuration: false, createdAt: now, updatedAt: now }
		]);
	});

	function event(formEntries: [string, string][]) {
		const form = new FormData();
		for (const [k, v] of formEntries) form.append(k, v);
		return {
			params: { companionId, date: '2026-01-01' },
			request: { formData: async () => form },
			locals: { user: { id: userId, role: 'member' as const }, locale: 'en' as const }
		} as Parameters<typeof actions.addActivity>[0];
	}

	async function seed(id: string, values: Partial<typeof schema.dailyEvents.$inferInsert>) {
		await db.insert(schema.dailyEvents).values({
			id,
			companionId,
			type: 'walk',
			loggedAt: now,
			...values
		} as typeof schema.dailyEvents.$inferInsert);
	}

	function row(id: string) {
		return db.query.dailyEvents.findFirst({ where: eq(schema.dailyEvents.id, id) });
	}

	it('addActivity stores a custom activity with its duration', async () => {
		await actions.addActivity(
			event([
				['type', 'custom:ps-timed'],
				['durationMinutes', '45'],
				['notes', 'add-timed']
			])
		);
		const rows = await db.query.dailyEvents.findMany({
			where: eq(schema.dailyEvents.notes, 'add-timed')
		});
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			type: 'other',
			customActivityId: 'ps-timed',
			durationMinutes: 45
		});
	});

	it('addActivity rejects a missing custom activity', async () => {
		const result = await actions.addActivity(event([['type', 'custom:missing']]));
		expect(result).toMatchObject({ status: 400 });
	});

	it('updateActivity switching a custom entry to walk clears the id', async () => {
		await seed('ps-u1', { type: 'other', customActivityId: 'ps-timed' });
		await actions.updateActivity(
			event([
				['id', 'ps-u1'],
				['type', 'walk']
			])
		);
		expect(await row('ps-u1')).toMatchObject({ type: 'walk', customActivityId: null });
	});

	it('updateActivity switching walk to a custom activity sets the id', async () => {
		await seed('ps-u2', { type: 'walk' });
		await actions.updateActivity(
			event([
				['id', 'ps-u2'],
				['type', 'custom:ps-timed']
			])
		);
		expect(await row('ps-u2')).toMatchObject({ type: 'other', customActivityId: 'ps-timed' });
	});

	it('updateActivity keeps the stored duration when the field is not sent', async () => {
		await seed('ps-u3', { type: 'other', customActivityId: 'ps-untimed', durationMinutes: 40 });
		await actions.updateActivity(
			event([
				['id', 'ps-u3'],
				['type', 'custom:ps-untimed']
			])
		);
		expect((await row('ps-u3'))?.durationMinutes).toBe(40);
	});

	it('updateActivity stores null for an empty duration field', async () => {
		await seed('ps-u4', { type: 'walk', durationMinutes: 30 });
		await actions.updateActivity(
			event([
				['id', 'ps-u4'],
				['type', 'walk'],
				['durationMinutes', '']
			])
		);
		expect((await row('ps-u4'))?.durationMinutes).toBeNull();
	});

	it('updateActivity moves an entry from one custom activity to another', async () => {
		await seed('ps-u5', { type: 'other', customActivityId: 'ps-timed' });
		await actions.updateActivity(
			event([
				['id', 'ps-u5'],
				['type', 'custom:ps-untimed']
			])
		);
		expect(await row('ps-u5')).toMatchObject({ customActivityId: 'ps-untimed' });
	});

	it('updateActivity keeps the custom activity when the choice is unchanged', async () => {
		await seed('ps-u6', { type: 'other', customActivityId: 'ps-timed' });
		await actions.updateActivity(
			event([
				['id', 'ps-u6'],
				['type', 'custom:ps-timed']
			])
		);
		expect(await row('ps-u6')).toMatchObject({ type: 'other', customActivityId: 'ps-timed' });
	});

	it('updateActivity rejects a missing custom activity', async () => {
		await seed('ps-u7', { type: 'walk' });
		const result = await actions.updateActivity(
			event([
				['id', 'ps-u7'],
				['type', 'custom:missing']
			])
		);
		expect(result).toMatchObject({ status: 400 });
		expect(await row('ps-u7')).toMatchObject({ type: 'walk', customActivityId: null });
	});

	it('addActivity stores null duration for an untimed custom activity', async () => {
		await actions.addActivity(
			event([
				['type', 'custom:ps-untimed'],
				['durationMinutes', '30'],
				['notes', 'add-untimed']
			])
		);
		const rows = await db.query.dailyEvents.findMany({
			where: eq(schema.dailyEvents.notes, 'add-untimed')
		});
		expect(rows[0]).toMatchObject({ customActivityId: 'ps-untimed', durationMinutes: null });
	});
});
