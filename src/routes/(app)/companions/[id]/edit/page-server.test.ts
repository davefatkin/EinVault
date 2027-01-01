import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, schema } from '#lib/server/db/index.js';
import { MAX_NOTE_LEN } from '#lib/textLimits.js';
import { actions } from './+page.server';

const PET = 'archive-pet';

async function archive(archivedAt: string) {
	const body = new FormData();
	body.set('archivedAt', archivedAt);
	return actions.archive({
		request: new Request('http://localhost/', { method: 'POST', body }),
		params: { id: PET },
		locals: { user: { id: 'archive-admin', role: 'admin' }, locale: 'en' }
	} as never);
}

async function stored() {
	const [row] = await db.select().from(schema.companions).where(eq(schema.companions.id, PET));
	return row.archivedAt?.toISOString() ?? null;
}

describe('archive action', () => {
	const tz = process.env.TZ;
	beforeEach(async () => {
		await db
			.insert(schema.companions)
			.values({ id: PET, name: PET } as typeof schema.companions.$inferInsert);
	});
	afterEach(async () => {
		vi.useRealTimers();
		if (tz === undefined) delete process.env.TZ;
		else process.env.TZ = tz;
		await db.delete(schema.companions);
	});

	it.each([
		['America/New_York', '2026-06-11T02:00:00Z', '2026-06-10T00:00:00.000Z'],
		['Pacific/Auckland', '2026-06-10T20:00:00Z', '2026-06-11T00:00:00.000Z']
	])('stores the local day in %s when the date is blank', async (zone, now, expected) => {
		process.env.TZ = zone;
		vi.useFakeTimers({ now: new Date(now), toFake: ['Date'] });
		await expect(archive('')).rejects.toMatchObject({ status: 302 });
		expect(await stored()).toBe(expected);
	});

	it('stores a chosen day as UTC midnight', async () => {
		process.env.TZ = 'America/New_York';
		await expect(archive('2026-05-01')).rejects.toMatchObject({ status: 302 });
		expect(await stored()).toBe('2026-05-01T00:00:00.000Z');
	});

	it('refuses a date that is not one', async () => {
		expect(await archive('soon')).toMatchObject({ status: 400 });
		expect(await stored()).toBeNull();
	});
});

describe('save action', () => {
	afterEach(async () => {
		await db.delete(schema.companions);
	});

	async function save(fields: Record<string, string>) {
		const body = new FormData();
		for (const [k, v] of Object.entries({ name: PET, ...fields })) body.set(k, v);
		return actions.save({
			request: new Request('http://localhost/', { method: 'POST', body }),
			params: { id: PET },
			locals: { user: { id: 'save-member', role: 'member' }, locale: 'en' }
		} as never);
	}

	it.each([
		['bio', 'Bio / notes'],
		['feedingSchedule', 'Feeding schedule'],
		['walkSchedule', 'Walk schedule']
	] as const)('refuses a %s over the limit and names the field', async (field, label) => {
		await db
			.insert(schema.companions)
			.values({ id: PET, name: PET } as typeof schema.companions.$inferInsert);
		const max = 'x'.repeat(MAX_NOTE_LEN);

		expect(await save({ [field]: max })).toEqual({ success: true });
		expect(await save({ [field]: `${max}x` })).toMatchObject({
			status: 400,
			data: { error: `${label}: Too long (max ${MAX_NOTE_LEN} characters).` }
		});

		const [row] = await db.select().from(schema.companions).where(eq(schema.companions.id, PET));
		expect(row[field]).toBe(max);
	});
});
