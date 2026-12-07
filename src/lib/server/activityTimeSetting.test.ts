import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, schema } from '#lib/server/db/index.js';
import { handleActivityTimeHiddenUpdate, handleActivityTimeWeeksUpdate } from './account';

function post(action: string, fields: [string, string][]): Request {
	const fd = new FormData();
	for (const [k, v] of fields) fd.append(k, v);
	return new Request(`http://localhost/?/${action}`, { method: 'POST', body: fd });
}

const weeks = (v: string) => post('setActivityTimeWeeks', [['weeks', v]]);
const hidden = (...keys: string[]) =>
	post(
		'setActivityTimeHidden',
		keys.map((k) => ['hidden', k])
	);

async function stored(id: string) {
	const row = await db.query.users.findFirst({ where: eq(schema.users.id, id) });
	return { weeks: row?.activityTimeWeeks ?? null, hidden: row?.activityTimeHidden ?? null };
}

const member = { id: 'u-at', role: 'member' };
const caretaker = { id: 'u-at-care', role: 'caretaker' };

beforeAll(async () => {
	await db.insert(schema.users).values([
		{ id: 'u-at', username: 'at-member', displayName: 'AT', role: 'member' },
		{ id: 'u-at-care', username: 'at-care', displayName: 'AT Care', role: 'caretaker' }
	] as (typeof schema.users.$inferInsert)[]);
});

describe('handleActivityTimeWeeksUpdate', () => {
	it('saves a valid range', async () => {
		const res = await handleActivityTimeWeeksUpdate(member, weeks('12'), 'en');
		expect(res).toEqual({ activityTimeSuccess: true });
		expect((await stored('u-at')).weeks).toBe(12);
	});

	it('saves all time as 0', async () => {
		const res = await handleActivityTimeWeeksUpdate(member, weeks('0'), 'en');
		expect(res).toEqual({ activityTimeSuccess: true });
		expect((await stored('u-at')).weeks).toBe(0);
		await handleActivityTimeWeeksUpdate(member, weeks('12'), 'en');
	});

	it('rejects a missing weeks field with 400 and keeps the stored value', async () => {
		const res = await handleActivityTimeWeeksUpdate(member, post('setActivityTimeWeeks', []), 'en');
		expect(res).toMatchObject({ status: 400, data: { error: 'Invalid activity time range.' } });
		expect((await stored('u-at')).weeks).toBe(12);
	});

	it('rejects values outside 4/12/0 with 400 and keeps the stored value', async () => {
		for (const bad of ['7', 'abc', '', '00', '4.0']) {
			const res = await handleActivityTimeWeeksUpdate(member, weeks(bad), 'en');
			expect(res).toMatchObject({ status: 400, data: { error: 'Invalid activity time range.' } });
		}
		expect((await stored('u-at')).weeks).toBe(12);
	});

	it('returns 403 for caretakers and writes nothing', async () => {
		const res = await handleActivityTimeWeeksUpdate(caretaker, weeks('4'), 'en');
		expect(res).toMatchObject({ status: 403 });
		expect((await stored('u-at-care')).weeks).toBeNull();
	});
});

describe('handleActivityTimeHiddenUpdate', () => {
	it('stores the hidden keys as given, without duplicates', async () => {
		const res = await handleActivityTimeHiddenUpdate(
			member,
			hidden('custom:ca-scent', 'type:walk', 'custom:ca-scent', 'custom:gone'),
			'en'
		);
		expect(res).toEqual({ activityTimeSuccess: true });
		expect((await stored('u-at')).hidden).toEqual(['custom:ca-scent', 'type:walk', 'custom:gone']);
	});

	it('rejects keys that do not match type:/custom: with a safe id', async () => {
		const before = (await stored('u-at')).hidden;
		for (const bad of [
			'walk',
			'foo:bar',
			'custom:',
			'custom:a b',
			'type:<x>',
			`custom:${'a'.repeat(65)}`
		]) {
			const res = await handleActivityTimeHiddenUpdate(member, hidden('type:walk', bad), 'en');
			expect(res).toMatchObject({ status: 400 });
		}
		expect((await stored('u-at')).hidden).toEqual(before);
	});

	it('saves an empty list when nothing is hidden', async () => {
		const res = await handleActivityTimeHiddenUpdate(member, hidden(), 'en');
		expect(res).toEqual({ activityTimeSuccess: true });
		expect((await stored('u-at')).hidden).toEqual([]);
	});

	it('keeps at most 50 keys', async () => {
		const keys = Array.from({ length: 60 }, (_, i) => `custom:k${i}`);
		await handleActivityTimeHiddenUpdate(member, hidden(...keys), 'en');
		expect((await stored('u-at')).hidden).toEqual(keys.slice(0, 50));
	});

	it('rejects keys longer than 70 characters with 400', async () => {
		await handleActivityTimeHiddenUpdate(member, hidden('type:walk'), 'en');
		const res = await handleActivityTimeHiddenUpdate(
			member,
			hidden('type:play', 'x'.repeat(71)),
			'en'
		);
		expect(res).toMatchObject({ status: 400, data: { error: 'Invalid activity selection.' } });
		expect((await stored('u-at')).hidden).toEqual(['type:walk']);
	});

	it('returns 403 for caretakers and writes nothing', async () => {
		const res = await handleActivityTimeHiddenUpdate(caretaker, hidden('type:walk'), 'en');
		expect(res).toMatchObject({ status: 403 });
		expect((await stored('u-at-care')).hidden).toBeNull();
	});
});
