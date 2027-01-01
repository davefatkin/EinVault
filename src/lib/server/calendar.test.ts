import { describe, it, expect, beforeEach, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, schema } from '#lib/server/db/index.js';
import { markdownToPlainText } from '#lib/markdown-plain.js';
import { getCalendarItems, feedDetailsFor } from './calendar';

vi.mock(
	'$app/env/private',
	() =>
		new Proxy({} as Record<string, string | undefined>, {
			get: (_, key: string) => (key === 'TZ' ? 'America/New_York' : process.env[key]),
			has: () => true
		})
);

// markdown-it has no known input that throws, so one is faked for the fallback test.
vi.mock('#lib/markdown-plain.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('#lib/markdown-plain.js')>();
	return {
		markdownToPlainText: vi.fn((md: string) => {
			if (md === 'cannot parse') throw new Error('cannot parse');
			return actual.markdownToPlainText(md);
		})
	};
});

const MEMBER = { id: 'm1', role: 'member' as const };
const NOW = new Date('2026-06-15T12:00:00Z');

async function seed() {
	await db.delete(schema.reminders);
	await db.delete(schema.healthEvents);
	await db.delete(schema.companionCaretakers);
	await db.delete(schema.companions);
	await db.delete(schema.users);
	await db
		.insert(schema.users)
		.values({ id: 'm1', username: 'm1', displayName: 'M', role: 'member' });
	await db.insert(schema.companions).values([
		{ id: 'c-active', name: 'Active', isActive: true },
		{ id: 'c-arch', name: 'Archived', isActive: false }
	]);
	await db.insert(schema.healthEvents).values([
		{
			id: 'h1',
			companionId: 'c-active',
			type: 'vet_visit',
			title: 'Vet',
			occurredAt: new Date('2026-06-10T12:00:00Z')
		},
		{
			id: 'h-old',
			companionId: 'c-active',
			type: 'vet_visit',
			title: 'Old',
			occurredAt: new Date('2025-01-01T12:00:00Z')
		},
		{
			id: 'h-arch',
			companionId: 'c-arch',
			type: 'vet_visit',
			title: 'Hidden',
			occurredAt: new Date('2026-06-10T12:00:00Z')
		}
	]);
	await db.insert(schema.reminders).values({
		id: 'rem1',
		companionId: 'c-active',
		title: 'Pill',
		type: 'medication',
		dueAt: new Date('2026-06-20T13:00:00Z'),
		isRecurring: false
	});
}

describe('getCalendarItems', () => {
	beforeEach(seed);

	it('member sees active-companion health + reminders, within window, not archived/old', async () => {
		const items = await getCalendarItems(MEMBER, {
			types: [],
			companionIds: [],
			historyDays: 90,
			now: NOW
		});
		const ids = items.map((i) => i.uid);
		expect(ids).toContain('health-h1@einvault');
		expect(ids).toContain('reminder-rem1@einvault');
		expect(ids).not.toContain('health-h-arch@einvault');
		expect(ids).not.toContain('health-h-old@einvault');
	});

	it('type filter narrows', async () => {
		const items = await getCalendarItems(MEMBER, {
			types: ['reminder'],
			companionIds: [],
			historyDays: 90,
			now: NOW
		});
		expect(items.every((i) => i.kind === 'reminder')).toBe(true);
	});

	it('historyDays 0 includes old events', async () => {
		const items = await getCalendarItems(MEMBER, {
			types: ['health'],
			companionIds: [],
			historyDays: 0,
			now: NOW
		});
		expect(items.map((i) => i.uid)).toContain('health-h-old@einvault');
	});

	it('companion filter restricts to the given id', async () => {
		const items = await getCalendarItems(MEMBER, {
			types: [],
			companionIds: ['nope'],
			historyDays: 90,
			now: NOW
		});
		expect(items).toHaveLength(0);
	});

	it('omits skipped occurrences from past reminder items', async () => {
		await db.insert(schema.reminders).values([
			{
				id: 'rem-skipped',
				companionId: 'c-active',
				title: 'Skipped dose',
				type: 'medication',
				dueAt: new Date('2026-06-10T13:00:00Z'),
				isRecurring: true,
				seriesId: 'series-1',
				completedAt: new Date('2026-06-10T13:05:00Z'),
				outcome: 'skipped'
			},
			{
				id: 'rem-completed',
				companionId: 'c-active',
				title: 'Completed dose',
				type: 'medication',
				dueAt: new Date('2026-06-11T13:00:00Z'),
				isRecurring: true,
				seriesId: 'series-1',
				completedAt: new Date('2026-06-11T13:05:00Z'),
				outcome: 'completed'
			}
		]);

		const items = await getCalendarItems(MEMBER, {
			types: [],
			companionIds: [],
			historyDays: 90,
			now: NOW
		});
		const ids = items.map((i) => i.uid);
		expect(ids).toContain('reminder-rem-completed@einvault');
		expect(ids).not.toContain('reminder-rem-skipped@einvault');
	});

	it('companion filter excludes shifts for a caretaker', async () => {
		await db
			.insert(schema.users)
			.values({ id: 'ct1', username: 'ct1', displayName: 'CT', role: 'caretaker' });
		await db.insert(schema.companionCaretakers).values({ userId: 'ct1', companionId: 'c-active' });
		// shift end is far in the future so getUpcomingShifts returns it
		await db.insert(schema.caretakerShifts).values({
			id: 'shift1',
			userId: 'ct1',
			startAt: new Date(Date.now() + 60_000),
			endAt: new Date(Date.now() + 3_600_000)
		});

		const items = await getCalendarItems(
			{ id: 'ct1', role: 'caretaker' },
			{ types: [], companionIds: ['c-active'], historyDays: 90, now: NOW }
		);
		expect(items.every((i) => i.kind !== 'shift')).toBe(true);
	});
});

describe('getCalendarItems health timing', () => {
	beforeEach(async () => {
		await seed();
		await db.delete(schema.healthEvents);
	});

	async function add(
		id: string,
		type: 'vet_visit' | 'incident',
		occurredAt: string,
		resolvedAt: string | null = null
	) {
		await db.insert(schema.healthEvents).values({
			id,
			companionId: 'c-active',
			type,
			title: id,
			occurredAt: new Date(occurredAt),
			resolvedAt: resolvedAt ? new Date(resolvedAt) : null
		});
	}

	async function find(id: string, historyDays = 0) {
		const items = await getCalendarItems(MEMBER, {
			types: ['health'],
			companionIds: [],
			historyDays,
			now: NOW
		});
		return items.find((i) => i.uid === `health-${id}@einvault`);
	}

	it('sends a non-incident health event as timed', async () => {
		await add('t1', 'vet_visit', '2026-06-10T18:30:00Z');
		const item = await find('t1');
		expect(item?.allDay).toBe(false);
		expect(item?.end).toBeUndefined();
	});

	it('keeps a health event at local midnight all-day', async () => {
		await add('t2', 'vet_visit', '2026-06-10T04:00:00Z');
		expect((await find('t2'))?.allDay).toBe(true);
	});

	it('keeps an incident all-day even with a time', async () => {
		await add('i1', 'incident', '2026-06-10T18:30:00Z');
		const item = await find('i1');
		expect(item?.allDay).toBe(true);
		expect(item?.end).toBeUndefined();
	});

	it('carries resolvedAt as the end of a resolved incident', async () => {
		await add('i2', 'incident', '2026-06-10T18:30:00Z', '2026-06-12T15:00:00Z');
		expect((await find('i2'))?.end).toEqual(new Date('2026-06-12T15:00:00Z'));
	});

	it('includes an incident that started before the window but resolved inside it', async () => {
		await add('i3', 'incident', '2026-04-01T12:00:00Z', '2026-06-01T12:00:00Z');
		expect(await find('i3', 30)).toBeDefined();
	});

	it('drops an incident resolved before the window', async () => {
		await add('i4', 'incident', '2026-04-01T12:00:00Z', '2026-04-02T12:00:00Z');
		expect(await find('i4', 30)).toBeUndefined();
	});

	it('keeps an ongoing incident older than the window', async () => {
		await add('i5', 'incident', '2026-01-01T12:00:00Z');
		expect(await find('i5', 30)).toBeDefined();
	});
});

describe('getCalendarItems linked reminders', () => {
	const FILTERS: Parameters<typeof getCalendarItems>[1] = {
		types: [],
		companionIds: [],
		historyDays: 90,
		now: NOW
	};

	beforeEach(async () => {
		await db.delete(schema.reminders);
		await db.delete(schema.healthEvents);
		await db.delete(schema.companionCaretakers);
		await db.delete(schema.companions);
		await db.delete(schema.users);
		await db
			.insert(schema.users)
			.values({ id: 'm1', username: 'm1', displayName: 'M', role: 'member' });
		await db.insert(schema.companions).values({ id: 'c-active', name: 'Active', isActive: true });
		await db.insert(schema.reminders).values([
			{
				id: 'r-oneoff',
				companionId: 'c-active',
				title: 'One-off',
				type: 'medication',
				dueAt: new Date('2026-06-10T13:00:00Z'),
				isRecurring: false,
				completedAt: new Date('2026-06-10T13:05:00Z'),
				outcome: 'completed'
			},
			{
				id: 'r-occ',
				companionId: 'c-active',
				title: 'Occurrence',
				type: 'medication',
				dueAt: new Date('2026-06-11T13:00:00Z'),
				isRecurring: true,
				seriesId: 'ser1',
				completedAt: new Date('2026-06-11T13:05:00Z'),
				outcome: 'completed'
			},
			{
				id: 'r-open',
				companionId: 'c-active',
				title: 'Open',
				type: 'medication',
				dueAt: new Date('2026-06-18T13:00:00Z'),
				isRecurring: true,
				seriesId: 'ser1'
			},
			{
				id: 'r-plain',
				companionId: 'c-active',
				title: 'Plain',
				type: 'medication',
				dueAt: new Date('2026-06-12T13:00:00Z'),
				isRecurring: false,
				completedAt: new Date('2026-06-12T13:05:00Z'),
				outcome: 'completed'
			}
		]);
	});

	function logEvent(id: string, reminderId: string | null, occurredAt: string) {
		return db.insert(schema.healthEvents).values({
			id,
			companionId: 'c-active',
			type: 'vet_visit',
			title: id,
			occurredAt: new Date(occurredAt),
			reminderId
		});
	}

	async function uids(filters = FILTERS) {
		return (await getCalendarItems(MEMBER, filters)).map((i) => i.uid);
	}

	it('hides a completed one-off whose linked event is in the feed', async () => {
		await logEvent('h-a', 'r-oneoff', '2026-06-10T13:05:00Z');
		const got = await uids();
		expect(got).toContain('health-h-a@einvault');
		expect(got).not.toContain('reminder-r-oneoff@einvault');
	});

	it('hides a completed recurring occurrence whose linked event is in the feed', async () => {
		await logEvent('h-b', 'r-occ', '2026-06-11T13:05:00Z');
		const got = await uids();
		expect(got).not.toContain('reminder-r-occ@einvault');
		expect(got).toContain('reminder-series-ser1@einvault');
	});

	it('keeps an unlinked completed reminder', async () => {
		await logEvent('h-c', 'r-oneoff', '2026-06-10T13:05:00Z');
		expect(await uids()).toContain('reminder-r-plain@einvault');
	});

	it('keeps the linked reminder in a reminders-only feed', async () => {
		await logEvent('h-d', 'r-oneoff', '2026-06-10T13:05:00Z');
		expect(await uids({ ...FILTERS, types: ['reminder'] })).toContain('reminder-r-oneoff@einvault');
	});

	it('keeps the linked reminder when the event is outside the history window', async () => {
		await logEvent('h-e', 'r-oneoff', '2026-04-16T13:00:00Z');
		const got = await uids({ ...FILTERS, historyDays: 30 });
		expect(got).not.toContain('health-h-e@einvault');
		expect(got).toContain('reminder-r-oneoff@einvault');
	});

	it('shows the reminder again once the linked event is deleted', async () => {
		await logEvent('h-f', 'r-oneoff', '2026-06-10T13:05:00Z');
		await db.delete(schema.healthEvents).where(eq(schema.healthEvents.id, 'h-f'));
		expect(await uids()).toContain('reminder-r-oneoff@einvault');
	});
});

describe('getCalendarItems details', () => {
	const FILTERS = { types: [], companionIds: [], historyDays: 0, now: NOW };

	beforeEach(async () => {
		await db.delete(schema.reminders);
		await db.delete(schema.healthEvents);
		await db.delete(schema.companionCaretakers);
		await db.delete(schema.companions);
		await db.delete(schema.users);
		await db
			.insert(schema.users)
			.values({ id: 'm1', username: 'm1', displayName: 'M', role: 'member' });
		await db.insert(schema.companions).values({ id: 'c1', name: 'Rex', isActive: true });
		await db.insert(schema.healthEvents).values([
			{
				id: 'hd1',
				companionId: 'c1',
				type: 'vet_visit',
				title: 'Checkup',
				notes: 'Temp > 39.5 **ok**',
				vetName: ' Dr. Lee ',
				vetClinic: 'Paws Clinic',
				occurredAt: new Date('2026-06-10T12:00:00Z')
			},
			{
				id: 'hd2',
				companionId: 'c1',
				type: 'other',
				title: 'Empty notes',
				notes: '***',
				vetName: '  ',
				occurredAt: new Date('2026-06-11T12:00:00Z')
			},
			{
				id: 'hd3',
				companionId: 'c1',
				type: 'incident',
				title: 'Limp',
				notes: 'Favoring **left** paw',
				occurredAt: new Date('2026-06-05T12:00:00Z'),
				resolvedAt: new Date('2026-06-08T12:00:00Z')
			}
		]);
		await db.insert(schema.reminders).values([
			{
				id: 'rd1',
				companionId: 'c1',
				title: 'One-off',
				description: 'Give with **food**',
				type: 'medication',
				dueAt: new Date('2026-06-20T13:00:00Z'),
				isRecurring: false
			},
			{
				id: 'rd2',
				companionId: 'c1',
				title: 'Daily',
				description: 'Half a tablet',
				type: 'medication',
				dueAt: new Date('2026-06-21T13:00:00Z'),
				isRecurring: true,
				recurrenceUnit: 'day',
				recurrenceInterval: 1,
				seriesId: 'sd1'
			}
		]);
	});

	const byUid = (items: Awaited<ReturnType<typeof getCalendarItems>>, uid: string) =>
		items.find((i) => i.uid === uid)!;

	it('adds no detail fields by default', async () => {
		const items = await getCalendarItems(MEMBER, FILTERS);
		expect(items.length).toBeGreaterThan(0);
		for (const i of items) {
			for (const k of ['notes', 'vetName', 'vetClinic', 'description']) {
				expect(k in i).toBe(false);
			}
		}
	});

	it('adds plain-text notes, vet and clinic to health items when details is on', async () => {
		const items = await getCalendarItems(MEMBER, { ...FILTERS, details: true });
		const h = byUid(items, 'health-hd1@einvault');
		expect(h.notes).toBe('Temp > 39.5 ok');
		expect(h.vetName).toBe('Dr. Lee');
		expect(h.vetClinic).toBe('Paws Clinic');
	});

	it('adds the description to reminders and series anchors when details is on', async () => {
		const items = await getCalendarItems(MEMBER, { ...FILTERS, details: true });
		expect(byUid(items, 'reminder-rd1@einvault').description).toBe('Give with food');
		expect(byUid(items, 'reminder-series-sd1@einvault').description).toBe('Half a tablet');
	});

	it('adds notes to a resolved incident without changing its end', async () => {
		const plain = byUid(await getCalendarItems(MEMBER, FILTERS), 'health-hd3@einvault');
		const items = await getCalendarItems(MEMBER, { ...FILTERS, details: true });
		const h = byUid(items, 'health-hd3@einvault');
		expect(h.notes).toBe('Favoring left paw');
		expect(h.end).toEqual(new Date('2026-06-08T12:00:00Z'));
		expect(h.end).toEqual(plain.end);
	});

	it('keeps the feed when one note cannot be parsed', async () => {
		await db
			.update(schema.healthEvents)
			.set({ notes: 'cannot parse' })
			.where(eq(schema.healthEvents.id, 'hd1'));
		const items = await getCalendarItems(MEMBER, { ...FILTERS, details: true });
		expect(vi.mocked(markdownToPlainText).mock.results.map((r) => r.type)).toContain('throw');
		expect(byUid(items, 'health-hd1@einvault').notes).toBe('cannot parse');
		expect(byUid(items, 'health-hd2@einvault')).toBeDefined();
		expect(byUid(items, 'reminder-rd1@einvault').description).toBe('Give with food');
	});

	it('leaves out parts that are empty after trimming', async () => {
		const items = await getCalendarItems(MEMBER, { ...FILTERS, details: true });
		const h = byUid(items, 'health-hd2@einvault');
		for (const k of ['notes', 'vetName', 'vetClinic']) expect(k in h).toBe(false);
	});

	it('feedDetailsFor never gives caretakers details', () => {
		expect(feedDetailsFor({ role: 'caretaker', calendarFeedDetails: true })).toBe(false);
		expect(feedDetailsFor({ role: 'member', calendarFeedDetails: true })).toBe(true);
		expect(feedDetailsFor({ role: 'member', calendarFeedDetails: false })).toBe(false);
	});
});
