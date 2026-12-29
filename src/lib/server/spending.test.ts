import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, schema } from '#lib/server/db/index.js';
import { insertExpense } from './expenses';
import { entryHref, hasSeveralPets, loadSpendingEntries } from './spending';

async function pet(id: string, name: string, isActive = true) {
	await db.insert(schema.companions).values({ id, name, isActive });
}

function expense(companionIds: string[], title = 'Vet', spentOn = '2026-05-01') {
	return db.transaction((tx) =>
		insertExpense(
			tx,
			{
				title,
				merchant: 'Shop',
				spentOn,
				lines: [
					{ category: 'medical', amountMinor: 1500 },
					{ category: 'food', amountMinor: 900 }
				],
				companionIds,
				note: null
			},
			{ documentId: null, healthEventId: null, currency: 'USD', createdBy: null }
		)
	);
}

async function supply(id: string, linked: string[], name = 'Kibble') {
	await db.insert(schema.supplies).values({ id, name, kind: 'counted', category: 'food' });
	await link(id, linked);
}

async function link(supplyId: string, companionIds: string[]) {
	await db.delete(schema.supplyCompanions).where(eq(schema.supplyCompanions.supplyId, supplyId));
	for (const companionId of companionIds)
		await db.insert(schema.supplyCompanions).values({ supplyId, companionId });
}

async function purchase(
	id: string,
	supplyId: string,
	petIds: string[],
	costMinor: number | null = 6000,
	at = new Date(2026, 4, 2, 12)
) {
	await db.insert(schema.supplyEvents).values({
		id,
		supplyId,
		type: 'purchase',
		at,
		costMinor,
		currency: costMinor === null ? null : 'USD'
	});
	for (const companionId of petIds)
		await db.insert(schema.supplyPurchaseCompanions).values({ eventId: id, companionId });
}

const byKey = async (companionId: string, allPets = false) =>
	new Map((await loadSpendingEntries({ companionId, allPets })).map((e) => [e.key, e]));

describe('entryHref', () => {
	const pets = [
		{ id: 'z', name: 'Abe', isActive: false },
		{ id: 'b', name: 'Bea', isActive: true },
		{ id: 'c', name: 'Cal', isActive: true }
	];

	it('prefers the page pet, then an active pet, then any pet', () => {
		expect(entryHref('c', pets, 'spending/1')).toBe('/c/spending/1');
		expect(entryHref('other', pets, 'spending/1')).toBe('/b/spending/1');
		expect(entryHref('other', [pets[0]], 'spending/1')).toBe('/z/spending/1');
		expect(entryHref('other', [], 'spending/1')).toBeNull();
	});
});

describe('hasSeveralPets', () => {
	it('counts archived pets', async () => {
		await db.delete(schema.companions);
		expect(await hasSeveralPets()).toBe(false);
		await pet('only', 'Only');
		expect(await hasSeveralPets()).toBe(false);
		await pet('gone', 'Gone', false);
		expect(await hasSeveralPets()).toBe(true);
	});
});

describe('loadSpendingEntries', () => {
	beforeAll(async () => {
		await pet('a', 'Ada');
		await pet('b', 'Bix');
		await pet('old', 'Abe', false);
	});

	it('reads an expense and a costed purchase', async () => {
		await pet('s1', 'Solo');
		const id = await expense(['s1']);
		await supply('sup-s1', ['s1']);
		await purchase('ev-s1', 'sup-s1', ['s1']);
		await db
			.update(schema.supplyEvents)
			.set({ merchant: 'Ganymede' })
			.where(eq(schema.supplyEvents.id, 'ev-s1'));
		await purchase('ev-s1-null', 'sup-s1', ['s1'], null);
		await purchase('ev-s1-zero', 'sup-s1', ['s1'], 0);
		await db.insert(schema.supplyEvents).values({
			id: 'ev-s1-use',
			supplyId: 'sup-s1',
			type: 'correction',
			at: new Date(),
			costMinor: 100,
			currency: 'USD'
		});

		const entries = await byKey('s1');
		expect([...entries.keys()].sort()).toEqual([`expense:${id}`, 'supply:ev-s1']);
		const companions = [{ id: 's1', name: 'Solo', isActive: true }];
		expect(entries.get(`expense:${id}`)).toEqual({
			key: `expense:${id}`,
			source: 'expense',
			title: 'Vet',
			merchant: 'Shop',
			date: '2026-05-01',
			createdAt: expect.any(Number),
			currency: 'USD',
			lines: [
				{ category: 'medical', amountMinor: 1500 },
				{ category: 'food', amountMinor: 900 }
			],
			companions,
			href: `/s1/spending/${id}`
		});
		expect(entries.get('supply:ev-s1')).toEqual({
			key: 'supply:ev-s1',
			source: 'supply',
			title: 'Kibble',
			merchant: 'Ganymede',
			date: '2026-05-02',
			createdAt: new Date(2026, 4, 2, 12).getTime(),
			currency: 'USD',
			lines: [{ category: 'food', amountMinor: 6000 }],
			companions,
			href: '/s1/supplies/sup-s1'
		});
	});

	it('dates a late evening purchase by the local day', async () => {
		await pet('nye', 'Nye');
		await supply('sup-nye', ['nye']);
		await purchase('ev-nye', 'sup-nye', ['nye'], 100, new Date(2026, 11, 31, 23, 30));
		expect((await byKey('nye')).get('supply:ev-nye')?.date).toBe('2026-12-31');
	});

	it('filters the pet view and returns shared entries once for all pets', async () => {
		const shared = `expense:${await expense(['b', 'a'])}`;
		const onlyB = `expense:${await expense(['b'])}`;
		const onlyOld = `expense:${await expense(['old'])}`;
		const nobodys = `expense:${await expense([])}`;
		await supply('sup-shared', ['a', 'b']);
		await purchase('ev-shared', 'sup-shared', ['a', 'b']);
		await purchase('ev-b', 'sup-shared', ['b']);
		await purchase('ev-nobody', 'sup-shared', []);

		const mine = await byKey('a');
		expect([...mine.keys()].sort()).toEqual([shared, 'supply:ev-shared'].sort());
		expect(mine.get(shared)?.companions.map((c) => c.id)).toEqual(['a', 'b']);
		expect(mine.get('supply:ev-shared')?.companions.map((c) => c.id)).toEqual(['a', 'b']);

		const all = await loadSpendingEntries({ companionId: 'a', allPets: true });
		const keys = all.map((e) => e.key);
		expect(new Set(keys).size).toBe(keys.length);
		expect(keys).toEqual(
			expect.arrayContaining([shared, onlyB, onlyOld, 'supply:ev-shared', 'supply:ev-b'])
		);
		expect(keys).not.toContain('supply:ev-nobody');
		expect(keys).not.toContain(nobodys);
		expect(all.find((e) => e.key === shared)?.companions.map((c) => c.name)).toEqual([
			'Ada',
			'Bix'
		]);
	});

	it('links under a pet that can show the entry', async () => {
		const onlyB = await expense(['b']);
		const onlyOld = await expense(['old']);
		await supply('sup-moved', ['a']);
		await purchase('ev-moved', 'sup-moved', ['a']);
		const href = async (key: string) => (await byKey('a', true)).get(key)?.href;

		expect(await href(`expense:${onlyB}`)).toBe(`/b/spending/${onlyB}`);
		expect(await href(`expense:${onlyOld}`)).toBe(`/old/spending/${onlyOld}`);
		expect(await href('supply:ev-moved')).toBe('/a/supplies/sup-moved');

		await link('sup-moved', ['b']);
		expect(await href('supply:ev-moved')).toBe('/b/supplies/sup-moved');
		await link('sup-moved', ['old']);
		expect(await href('supply:ev-moved')).toBeNull();
		// The page's own pet keeps its link even when archived.
		expect((await byKey('old', true)).get('supply:ev-moved')?.href).toBe('/old/supplies/sup-moved');
		await link('sup-moved', []);
		expect(await href('supply:ev-moved')).toBeNull();
	});
});
