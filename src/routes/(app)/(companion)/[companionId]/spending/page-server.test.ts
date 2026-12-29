import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, schema } from '#lib/server/db/index.js';
import { localDateISO } from '#lib/date.js';
import { load } from './+page.server';

const today = localDateISO();
const thisYear = Number(today.slice(0, 4));

async function pet(id: string) {
	await db
		.insert(schema.companions)
		.values({ id, name: id } as typeof schema.companions.$inferInsert);
}

let count = 0;
async function expense(companionId: string, spentOn: string, category: 'food' | 'toys' = 'food') {
	const id = `sp-${++count}`;
	await db.insert(schema.expenses).values({ id, spentOn, currency: 'USD' });
	await db
		.insert(schema.expenseLines)
		.values({ id, expenseId: id, category, amountMinor: 100, position: 0 });
	await db.insert(schema.expenseCompanions).values({ expenseId: id, companionId });
}

type Data = Exclude<Awaited<ReturnType<typeof load>>, void>;
function open(companionId: string, query = '', role = 'member') {
	return load({
		params: { companionId },
		locals: { user: { id: 'sp-user', role }, locale: 'en' },
		parent: async () => ({ companion: { id: companionId } }),
		url: new URL(`http://localhost/${companionId}/spending${query}`)
	} as never) as Promise<Data>;
}

// Runs before the other pets exist, and leaves none behind.
describe('spending page load with one pet', () => {
	beforeAll(async () => {
		await pet('sp-solo');
		await expense('sp-solo', today);
	});
	afterAll(async () => {
		await db.delete(schema.expenses);
		await db.delete(schema.companions);
	});

	it('ignores pets=all', async () => {
		const solo = await open('sp-solo', '?pets=all');
		expect(solo).toMatchObject({ severalPets: false, allPets: false });
		expect(solo.currencies[0].companions).toEqual([]);
	});
});

describe('spending page load', () => {
	beforeAll(async () => {
		for (const id of ['sp-pet', 'sp-many', 'sp-none']) await pet(id);
		await expense('sp-pet', today);
		await expense('sp-pet', `${thisYear - 2}-06-15`, 'toys');
		for (let i = 0; i < 101; i++) await expense('sp-many', today);
	});

	it('sends a caretaker to /care', async () => {
		await expect(open('sp-pet', '', 'caretaker')).rejects.toMatchObject({
			status: 302,
			location: '/care'
		});
	});

	it('steps between the oldest entry and today', async () => {
		const now = await open('sp-pet');
		expect(now.period).toEqual({ kind: 'year', year: thisYear });
		expect(now.previous).toEqual({ kind: 'year', year: thisYear - 1 });
		expect(now.next).toBeNull();

		const oldest = await open('sp-pet', `?period=year&at=${thisYear - 2}`);
		expect(oldest.previous).toBeNull();
		expect(oldest.next).toEqual({ kind: 'year', year: thisYear - 1 });

		const all = await open('sp-pet', '?period=all');
		expect([all.previous, all.next]).toEqual([null, null]);
	});

	it('tells an empty period from a pet with no costs', async () => {
		const gap = await open('sp-pet', `?period=year&at=${thisYear - 1}`);
		expect(gap).toMatchObject({ hasCosts: true, currencies: [], rows: [] });
		expect((await open('sp-none')).hasCosts).toBe(false);
	});

	it('covers every pet with pets=all, back to the oldest entry of any', async () => {
		expect(await open('sp-many')).toMatchObject({
			severalPets: true,
			allPets: false,
			previous: null
		});
		const many = await open('sp-many', '?pets=all');
		expect(many.allPets).toBe(true);
		expect(many.previous).toEqual({ kind: 'year', year: thisYear - 1 });
		expect(many.currencies[0].companions.map((c: { id: string }) => c.id)).toEqual([
			'sp-many',
			'sp-pet'
		]);
		expect((await open('sp-none', '?pets=all')).hasCosts).toBe(true);
		expect((await open('sp-pet', '?pets=other')).allPets).toBe(false);
	});

	it('filters the entries by a known category and ignores any other', async () => {
		const toys = await open('sp-pet', '?period=all&category=toys');
		expect(toys.category).toBe('toys');
		expect(toys.rows).toHaveLength(1);
		expect(toys.currencies[0].totalMinor).toBe(200);

		const junk = await open('sp-pet', '?period=all&category=junk');
		expect(junk.category).toBeNull();
		expect(junk.rows).toHaveLength(2);
	});

	it('shows 50 more entries at a time while totals cover all of them', async () => {
		const first = await open('sp-many');
		expect(first.rows).toHaveLength(50);
		expect(first.moreRows).toBe(2);
		expect(first.currencies[0].totalMinor).toBe(10_100);

		const last = await open('sp-many', '?show=3');
		expect(last.rows).toHaveLength(101);
		expect(last.moreRows).toBeNull();
	});

	it('shows every entry for a huge page number and the first page for a bad one', async () => {
		for (const show of ['4', '999999999', '1e999']) {
			const all = await open('sp-many', `?show=${show}`);
			expect(all.rows, show).toHaveLength(101);
			expect(all.moreRows, show).toBeNull();
		}
		for (const show of ['0', '-3', '-1e999', 'junk', '']) {
			const first = await open('sp-many', `?show=${show}`);
			expect(first.rows, show).toHaveLength(50);
			expect(first.moreRows, show).toBe(2);
		}
		expect(await open('sp-none', '?show=5')).toMatchObject({ rows: [], moreRows: null });
	});

	it('keeps offering more past 1,000 entries until all are shown', async () => {
		await pet('sp-thousand');
		const many = Array.from({ length: 1051 }, (_, i) => `sp-thousand-${i}`);
		db.transaction((tx) => {
			for (const id of many) {
				tx.insert(schema.expenses).values({ id, spentOn: today, currency: 'USD' }).run();
				tx.insert(schema.expenseLines)
					.values({ id, expenseId: id, category: 'food', amountMinor: 100, position: 0 })
					.run();
				tx.insert(schema.expenseCompanions)
					.values({ expenseId: id, companionId: 'sp-thousand' })
					.run();
			}
		});
		const capped = await open('sp-thousand', '?show=20');
		expect(capped.rows).toHaveLength(1000);
		expect(capped.moreRows).toBe(21);
		const all = await open('sp-thousand', '?show=22');
		expect(all.rows).toHaveLength(1051);
		expect(all.moreRows).toBeNull();
	});
});
