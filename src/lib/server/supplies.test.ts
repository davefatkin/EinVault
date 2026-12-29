import { describe, it, expect, beforeAll, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, schema } from '#lib/server/db/index.js';
import { addDaysYmd, localDateISO } from '#lib/date.js';
import { isLowStock } from '#lib/supplies.js';
import { MAX_NOTE_LEN } from '#lib/textLimits.js';
import { logDose } from './medications';
import {
	applyDoseStock,
	restoreDoseStock,
	createSupply,
	insertSupply,
	updateSupply,
	deleteSupply,
	logPurchase,
	getPurchase,
	lastPurchaseStore,
	updatePurchase,
	listSupplyEvents,
	parsePurchaseStore,
	correctCount,
	deleteSupplyEvent,
	replayDurationStock,
	getSupplyForCompanion,
	companionHasSupplies,
	listSupplyMedications,
	loadSupplyStates,
	parseSupplyForm,
	parseUnits,
	type SupplyInput
} from './supplies';

// Lets one test break the Nth expense copy, to see the whole delete roll back.
const copy = vi.hoisted(() => ({ failOn: 0, calls: 0 }));
vi.mock('#lib/server/expenses.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('#lib/server/expenses.js')>();
	return {
		...actual,
		insertExpense: (...args: Parameters<typeof actual.insertExpense>) => {
			if (copy.failOn && ++copy.calls === copy.failOn) throw new Error('copy failed');
			return actual.insertExpense(...args);
		}
	};
});

const C1 = 'c-sup-1';
const C2 = 'c-sup-2';
const U1 = 'u-sup-1';
const NOW = new Date(2026, 10, 9, 15, 30, 0);

function input(p: Partial<SupplyInput> = {}): SupplyInput {
	return {
		name: 'Carprofen',
		kind: 'counted',
		category: 'other',
		unit: 'tablets',
		startingQuantity: null,
		firstPurchaseDate: null,
		firstPurchaseUnits: null,
		lastsDays: null,
		expiresOn: null,
		alertsEnabled: true,
		runOutLeadDays: '7',
		expiryLeadDays: '14',
		lowStockAt: null,
		notes: null,
		...p
	};
}
const durationInput = (p: Partial<SupplyInput> = {}) =>
	input({ name: 'Poop bags', kind: 'duration', unit: null, lastsDays: 30, ...p });

async function supplyRow(id: string) {
	return (await db.query.supplies.findFirst({ where: eq(schema.supplies.id, id) }))!;
}
async function eventsOf(id: string) {
	return db.select().from(schema.supplyEvents).where(eq(schema.supplyEvents.supplyId, id));
}
async function setQuantity(id: string, quantity: number) {
	await db.update(schema.supplies).set({ quantity }).where(eq(schema.supplies.id, id));
}

let n = 0;
async function med(supplyId: string | null, doseUnits = 1) {
	const id = `m-sup-${++n}`;
	await db.insert(schema.medications).values({
		id,
		companionId: C1,
		name: 'Carprofen',
		startedOn: '2026-01-01',
		supplyId,
		doseUnits
	});
	return id;
}
async function dose(medicationId: string, givenAt = NOW) {
	const id = `d-sup-${++n}`;
	await db
		.insert(schema.medicationDoses)
		.values({ id, medicationId, givenAt, givenBy: U1, source: 'manual' });
	db.transaction((tx) => applyDoseStock(tx, { id, medicationId, givenAt, givenBy: U1 }));
	return id;
}
function restore(doseIds: string[]) {
	db.transaction((tx) => restoreDoseStock(tx, doseIds));
}
function purchase(
	supplyId: string,
	p: Partial<Parameters<typeof logPurchase>[2]> = {},
	now = NOW
): string {
	return db.transaction((tx) =>
		logPurchase(
			tx,
			supplyId,
			{
				date: localDateISO(now),
				quantity: null,
				addsToStock: false,
				costMinor: null,
				currency: 'USD',
				expiresOn: null,
				documentId: null,
				companionId: null,
				note: null,
				merchant: null,
				productRef: null,
				...p
			},
			U1,
			now
		)
	);
}

beforeAll(async () => {
	await db.insert(schema.companions).values([
		{ id: C1, name: 'Ein' },
		{ id: C2, name: 'Edward' }
	]);
	await db
		.insert(schema.users)
		.values({ id: U1, username: 'sup1', displayName: 'Dave', role: 'member', passwordHash: 'x' });
});

describe('createSupply', () => {
	it('counted with a starting quantity writes a purchase with no cost', async () => {
		const id = await createSupply(input({ startingQuantity: 30 }), [C1, C2], U1);
		const s = await supplyRow(id);
		expect(s).toMatchObject({ kind: 'counted', quantity: 30, unit: 'tablets', createdBy: U1 });
		const ev = await eventsOf(id);
		expect(ev).toHaveLength(1);
		expect(ev[0]).toMatchObject({
			type: 'purchase',
			quantityDelta: 30,
			costMinor: null,
			currency: null,
			createdBy: U1
		});
		const links = await db
			.select()
			.from(schema.supplyCompanions)
			.where(eq(schema.supplyCompanions.supplyId, id));
		expect(links.map((l) => l.companionId).sort()).toEqual([C1, C2]);
	});

	it('counted without a starting quantity starts at 0 with no history', async () => {
		const id = await createSupply(input(), [C1], U1);
		expect((await supplyRow(id)).quantity).toBe(0);
		expect(await eventsOf(id)).toEqual([]);
	});

	it('duration with a first purchase date sets stocked_on and writes a purchase', async () => {
		const id = await createSupply(durationInput({ firstPurchaseDate: '2026-11-01' }), [C1], U1);
		const s = await supplyRow(id);
		expect(s).toMatchObject({ kind: 'duration', quantity: null, lastsDays: 30 });
		expect(s.stockedOn).toBe('2026-11-01');
		const ev = await eventsOf(id);
		expect(ev).toHaveLength(1);
		expect(ev[0]).toMatchObject({ type: 'purchase', quantityDelta: 1 });
		expect(localDateISO(ev[0].at)).toBe('2026-11-01');
	});
});

describe('insertSupply', () => {
	it('a backdated counted start carries the cost, receipt and pet', async () => {
		await db.insert(schema.documents).values({
			id: 'doc-sup-1',
			companionId: C1,
			filename: 'r.png',
			provider: 'local',
			storageKey: 'documents/c-sup-1/r.png',
			title: 'Receipt: Carprofen',
			category: 'receipt',
			mimeType: 'image/png',
			uploadedBy: U1
		});
		const id = db.transaction((tx) =>
			insertSupply(
				tx,
				input({ startingQuantity: 20, firstPurchaseDate: '2026-11-02' }),
				[C1],
				U1,
				'EUR',
				{
					costMinor: 1999,
					documentId: 'doc-sup-1',
					companionId: C1,
					merchant: 'Ganymede',
					productRef: 'GPS-1'
				},
				NOW
			)
		);
		expect((await supplyRow(id)).quantity).toBe(20);
		const [ev] = await eventsOf(id);
		expect(ev).toMatchObject({
			quantityDelta: 20,
			costMinor: 1999,
			currency: 'EUR',
			documentId: 'doc-sup-1',
			companionId: C1,
			merchant: 'Ganymede',
			productRef: 'GPS-1'
		});
		expect(localDateISO(ev.at)).toBe('2026-11-02');
	});

	it('a counted start with no date is bought today', async () => {
		const id = db.transaction((tx) =>
			insertSupply(tx, input({ startingQuantity: 4 }), [C1], U1, 'USD', null, NOW)
		);
		const [ev] = await eventsOf(id);
		expect(localDateISO(ev.at)).toBe(localDateISO(NOW));
		expect(ev).toMatchObject({ costMinor: null, documentId: null, companionId: null });
	});
});

describe('applyDoseStock / restoreDoseStock', () => {
	it('a dose of 1 at 3 leaves 2 and one use event of -1; the version stays', async () => {
		const s = await createSupply(input({ startingQuantity: 3 }), [C1], U1);
		const version = (await supplyRow(s)).stockVersion;
		const m = await med(s);
		const d = await dose(m);
		expect((await supplyRow(s)).quantity).toBe(2);
		expect((await supplyRow(s)).stockVersion).toBe(version);
		const uses = (await eventsOf(s)).filter((e) => e.type === 'use');
		expect(uses).toHaveLength(1);
		expect(uses[0]).toMatchObject({
			quantityDelta: -1,
			doseId: d,
			companionId: C1,
			createdBy: U1,
			at: NOW
		});
	});

	it('a dose of 1 at 0.5 records -0.5, and restoring it puts back 0.5', async () => {
		const s = await createSupply(input({ startingQuantity: 1 }), [C1], U1);
		await setQuantity(s, 0.5);
		const m = await med(s);
		const d = await dose(m);
		expect((await supplyRow(s)).quantity).toBe(0);
		expect((await eventsOf(s)).find((e) => e.type === 'use')?.quantityDelta).toBe(-0.5);
		restore([d]);
		expect((await supplyRow(s)).quantity).toBe(0.5);
		expect((await eventsOf(s)).filter((e) => e.type === 'use')).toEqual([]);
	});

	it('a dose at 0 still records a use event of 0', async () => {
		const s = await createSupply(input(), [C1], U1);
		const m = await med(s);
		await dose(m);
		expect((await supplyRow(s)).quantity).toBe(0);
		const uses = (await eventsOf(s)).filter((e) => e.type === 'use');
		expect(uses).toHaveLength(1);
		expect(uses[0].quantityDelta).toBe(0);
	});

	it('uses the medication dose units', async () => {
		const s = await createSupply(input({ startingQuantity: 10 }), [C1], U1);
		const m = await med(s, 2.5);
		await dose(m);
		expect((await supplyRow(s)).quantity).toBe(7.5);
	});

	it('a medication with a duration supply or none writes nothing', async () => {
		const s = await createSupply(durationInput({ firstPurchaseDate: '2026-11-01' }), [C1], U1);
		const before = await supplyRow(s);
		await dose(await med(s));
		await dose(await med(null));
		expect(await supplyRow(s)).toEqual(before);
		expect((await eventsOf(s)).filter((e) => e.type === 'use')).toEqual([]);
	});

	it('restoring no doses, or doses without use events, is a no-op', async () => {
		const s = await createSupply(input({ startingQuantity: 5 }), [C1], U1);
		const plain = await med(null);
		const d = await dose(plain);
		restore([]);
		restore([d, 'nope']);
		expect((await supplyRow(s)).quantity).toBe(5);
	});

	it('tenths add up exactly: 5.3 less three 0.1 doses is 5, 0.3 less three is 0', async () => {
		const s = await createSupply(input({ startingQuantity: 5.3 }), [C1], U1);
		const m = await med(s, 0.1);
		for (let i = 0; i < 3; i++) await dose(m);
		const row = await supplyRow(s);
		expect(row.quantity).toBe(5);
		expect(isLowStock(row.quantity, 5)).toBe(true);
		const deltas = (await eventsOf(s)).filter((e) => e.type === 'use').map((e) => e.quantityDelta);
		expect(deltas).toEqual([-0.1, -0.1, -0.1]);

		const small = await createSupply(input({ startingQuantity: 0.3 }), [C1], U1);
		const sm = await med(small, 0.1);
		const ds = [await dose(sm), await dose(sm), await dose(sm)];
		expect((await supplyRow(small)).quantity).toBe(0);
		// Restoring them all comes back to exactly 0.3.
		restore(ds);
		expect((await supplyRow(small)).quantity).toBe(0.3);
	});

	it('deleting the medication keeps the count and the use event, unlinked', async () => {
		const s = await createSupply(input({ startingQuantity: 5 }), [C1], U1);
		const m = await med(s);
		await dose(m);
		await db.delete(schema.medications).where(eq(schema.medications.id, m));
		expect((await supplyRow(s)).quantity).toBe(4);
		const uses = (await eventsOf(s)).filter((e) => e.type === 'use');
		expect(uses).toHaveLength(1);
		expect(uses[0]).toMatchObject({ quantityDelta: -1, doseId: null });
	});
});

describe('logPurchase', () => {
	it('a counted purchase of 30 adds 30 and writes a new stock version', async () => {
		const s = await createSupply(input(), [C1, C2], U1);
		const version = (await supplyRow(s)).stockVersion;
		const ev = purchase(s, { quantity: 30, costMinor: 1250, companionId: C2, note: 'Chewy' });
		const row = await supplyRow(s);
		expect(row.quantity).toBe(30);
		expect(row.stockVersion).not.toBe(version);
		const [e] = (await eventsOf(s)).filter((x) => x.id === ev);
		expect(e).toMatchObject({
			type: 'purchase',
			quantityDelta: 30,
			costMinor: 1250,
			currency: 'USD',
			companionId: C2,
			note: 'Chewy',
			createdBy: U1,
			at: NOW
		});
	});

	it('a past purchase is dated local noon; a given expiry replaces the old one', async () => {
		const s = await createSupply(input({ expiresOn: '2027-01-01' }), [C1], U1);
		const ev = purchase(s, { date: '2026-11-03', quantity: 5 });
		const [e] = (await eventsOf(s)).filter((x) => x.id === ev);
		expect(e.at).toEqual(new Date(2026, 10, 3, 12, 0, 0));
		expect((await supplyRow(s)).expiresOn).toBe('2027-01-01');
		purchase(s, { quantity: 5, expiresOn: '2027-06-01' });
		expect((await supplyRow(s)).expiresOn).toBe('2027-06-01');
	});

	it('a backfilled purchase older than stocked_on leaves it', async () => {
		const s = await createSupply(durationInput({ firstPurchaseDate: '2026-11-05' }), [C1], U1);
		purchase(s, { date: '2026-11-01' });
		expect((await supplyRow(s)).stockedOn).toBe('2026-11-05');
		purchase(s, { date: '2026-11-07' });
		expect((await supplyRow(s)).stockedOn).toBe('2026-11-07');
	});

	it('same-day purchases sum', async () => {
		const s = await createSupply(durationInput({ lastsDays: 11 }), [C1], U1);
		purchase(s, { quantity: 1, addsToStock: false });
		purchase(s, { quantity: 1, addsToStock: false });
		const row = await supplyRow(s);
		expect(row.stockedUnits).toBe(2);
		expect(row.stockedOn).toBe(localDateISO(NOW));
		expect((await eventsOf(s)).map((e) => e.quantityDelta)).toEqual([1, 1]);
	});

	it('projects units left from stocked units, rounding up', async () => {
		const s = await createSupply(durationInput({ lastsDays: 11 }), [C1], U1);
		purchase(s, { quantity: 1 });
		purchase(s, { quantity: 1 });
		const today = localDateISO(NOW);
		const [now] = await loadSupplyStates({ supplyId: s, today });
		expect(now.daysLeft).toBe(22);
		expect(now.unitsLeft).toBe(2);
		const [later] = await loadSupplyStates({ supplyId: s, today: addDaysYmd(today, 1) });
		expect(later.daysLeft).toBe(21);
		expect(later.unitsLeft).toBe(2);
		const [out] = await loadSupplyStates({ supplyId: s, today: addDaysYmd(today, 40) });
		expect(out.unitsLeft).toBe(0);
	});

	it('counted supplies have no units left', async () => {
		const s = await createSupply(input({ startingQuantity: 5 }), [C1], U1);
		const [state] = await loadSupplyStates({ supplyId: s, today: localDateISO(NOW) });
		expect(state.unitsLeft).toBeNull();
	});

	it('legacy null units count as 1', async () => {
		const s = await createSupply(durationInput({ lastsDays: 11 }), [C1], U1);
		await db.insert(schema.supplyEvents).values({
			id: `legacy-${++n}`,
			supplyId: s,
			type: 'purchase',
			at: new Date(2026, 10, 7, 12, 0, 0),
			quantityDelta: null
		});
		purchase(s, { date: '2026-11-09', quantity: 1, addsToStock: true });
		expect((await supplyRow(s)).stockedUnits).toBe(2);
	});

	it('deleting an add purchase removes its units', async () => {
		const s = await createSupply(durationInput({ lastsDays: 11 }), [C1], U1);
		purchase(s, { date: '2026-11-01', quantity: 1 });
		const add = purchase(s, { date: '2026-11-04', quantity: 1, addsToStock: true });
		expect((await supplyRow(s)).stockedUnits).toBe(2);
		const version = (await supplyRow(s)).stockVersion;
		expect(await deleteSupplyEvent(s, add)).toBe(true);
		const row = await supplyRow(s);
		expect(row.stockedOn).toBe('2026-11-01');
		expect(row.stockedUnits).toBe(1);
		expect(row.stockVersion).not.toBe(version);
	});

	it('add after run-out resets', async () => {
		const s = await createSupply(durationInput({ lastsDays: 11 }), [C1], U1);
		purchase(s, { date: '2026-11-01', quantity: 1 });
		purchase(s, { date: '2026-11-12', quantity: 1, addsToStock: true });
		const row = await supplyRow(s);
		expect(row.stockedOn).toBe('2026-11-12');
		expect(row.stockedUnits).toBe(1);
	});

	it('an add on the run-out day starts fresh', async () => {
		const s = await createSupply(durationInput({ lastsDays: 8 }), [C1], U1);
		purchase(s, { date: '2026-11-01', quantity: 1 });
		purchase(s, { date: '2026-11-09', quantity: 1, addsToStock: true });
		const row = await supplyRow(s);
		expect(row.stockedOn).toBe('2026-11-09');
		expect(row.stockedUnits).toBe(1);
	});

	it('editing lasts_days re-replays', async () => {
		const s = await createSupply(durationInput({ lastsDays: 11 }), [C1], U1);
		purchase(s, { date: '2026-11-01', quantity: 1 });
		purchase(s, { date: '2026-11-09', quantity: 1, addsToStock: true });
		expect((await supplyRow(s)).stockedUnits).toBe(2);
		await updateSupply(s, durationInput({ lastsDays: 7 }), [C1]);
		const row = await supplyRow(s);
		expect(row.stockedOn).toBe('2026-11-09');
		expect(row.stockedUnits).toBe(1);
	});

	it('editing lasts_days changes the stock version, a rename keeps it', async () => {
		const s = await createSupply(durationInput({ lastsDays: 11 }), [C1], U1);
		purchase(s, { date: '2026-11-01', quantity: 1 });
		const v0 = (await supplyRow(s)).stockVersion;
		await updateSupply(s, durationInput({ lastsDays: 11, name: 'Renamed' }), [C1]);
		expect((await supplyRow(s)).stockVersion).toBe(v0);
		await updateSupply(s, durationInput({ lastsDays: 7, name: 'Renamed' }), [C1]);
		expect((await supplyRow(s)).stockVersion).not.toBe(v0);
	});

	it('createSupply duration with firstPurchaseUnits 3', async () => {
		const s = await createSupply(
			durationInput({ firstPurchaseDate: '2026-11-05', firstPurchaseUnits: 3 }),
			[C1],
			U1
		);
		expect((await eventsOf(s))[0].quantityDelta).toBe(3);
		expect((await supplyRow(s)).stockedUnits).toBe(3);
	});
});

describe('parsePurchaseStore', () => {
	const form = (merchant: string, productRef: string) => {
		const data = new FormData();
		data.set('merchant', merchant);
		data.set('productRef', productRef);
		return data;
	};

	it('trims, and stores blank as null', () => {
		expect(parsePurchaseStore(form('  Ganymede  ', '   '))).toEqual({
			ok: true,
			value: { merchant: 'Ganymede', productRef: null }
		});
		expect(parsePurchaseStore(new FormData())).toEqual({
			ok: true,
			value: { merchant: null, productRef: null }
		});
	});

	it('takes 200 characters and refuses 201', () => {
		expect(parsePurchaseStore(form('a'.repeat(200), 'b'.repeat(200))).ok).toBe(true);
		expect(parsePurchaseStore(form('a'.repeat(201), ''))).toMatchObject({
			ok: false,
			error: 'error.expenseMerchantTooLong',
			vars: { max: 200 }
		});
		expect(parsePurchaseStore(form('', 'b'.repeat(201)))).toMatchObject({
			ok: false,
			error: 'error.productRefTooLong',
			vars: { max: 200 }
		});
	});
});

describe('purchase store and reference', () => {
	it('are listed in the history of a purchase', async () => {
		const s = await createSupply(input(), [C1], U1);
		purchase(s, { quantity: 5, merchant: 'Ganymede', productRef: 'GPS-1' });
		const [event] = await listSupplyEvents(s, 1);
		expect(event).toMatchObject({ merchant: 'Ganymede', productRef: 'GPS-1' });
	});

	it('lastPurchaseStore is null for a supply without purchases', async () => {
		const s = await createSupply(input(), [C1], U1);
		expect(await lastPurchaseStore(s)).toBeNull();
	});

	it('lastPurchaseStore finds the newest purchase past 60 later uses', async () => {
		const s = await createSupply(input(), [C1], U1);
		purchase(s, { quantity: 100, merchant: 'Ganymede', productRef: 'GPS-1' });
		const m = await med(s);
		for (let i = 1; i <= 60; i++) await dose(m, new Date(NOW.getTime() + i * 60_000));
		expect(await lastPurchaseStore(s)).toEqual({ merchant: 'Ganymede', productRef: 'GPS-1' });
	});

	it('lastPurchaseStore does not fall back to an older purchase', async () => {
		const s = await createSupply(input(), [C1], U1);
		purchase(s, { date: '2026-11-01', quantity: 5, merchant: 'Ganymede', productRef: 'GPS-1' });
		purchase(s, { quantity: 5 });
		expect(await lastPurchaseStore(s)).toEqual({ merchant: null, productRef: null });
	});

	it('lastPurchaseStore takes the one inserted last within the same second', async () => {
		const s = await createSupply(input(), [C1], U1);
		purchase(s, { quantity: 5, merchant: 'First', productRef: '1' });
		purchase(s, { quantity: 5, merchant: 'Second', productRef: '2' });
		expect(await lastPurchaseStore(s)).toEqual({ merchant: 'Second', productRef: '2' });
	});
});

describe('replayDurationStock', () => {
	const e = (date: string, units: number, addsToStock: boolean) => ({ date, units, addsToStock });
	it('no purchases', () => {
		expect(replayDurationStock([], 11)).toEqual({ stockedOn: null, stockedUnits: 1 });
	});
	it('same-day purchases sum', () => {
		expect(replayDurationStock([e('2026-12-01', 1, false), e('2026-12-01', 1, false)], 11)).toEqual(
			{ stockedOn: '2026-12-01', stockedUnits: 2 }
		);
	});
	it('a later purchase resets by default', () => {
		expect(replayDurationStock([e('2026-12-01', 2, false), e('2026-12-08', 1, false)], 11)).toEqual(
			{ stockedOn: '2026-12-08', stockedUnits: 1 }
		);
	});
	it('an add with stock left stacks', () => {
		expect(replayDurationStock([e('2026-12-01', 1, false), e('2026-12-08', 1, true)], 11)).toEqual({
			stockedOn: '2026-12-01',
			stockedUnits: 2
		});
	});
	it('an add after run-out resets', () => {
		expect(replayDurationStock([e('2026-12-01', 1, false), e('2026-12-12', 1, true)], 11)).toEqual({
			stockedOn: '2026-12-12',
			stockedUnits: 1
		});
	});
	it('same-day purchases with mixed flags are order-independent', () => {
		const want = { stockedOn: '2026-12-01', stockedUnits: 3 };
		expect(
			replayDurationStock(
				[e('2026-12-01', 1, false), e('2026-12-05', 1, true), e('2026-12-05', 1, false)],
				10
			)
		).toEqual(want);
		expect(
			replayDurationStock(
				[e('2026-12-01', 1, false), e('2026-12-05', 1, false), e('2026-12-05', 1, true)],
				10
			)
		).toEqual(want);
		expect(replayDurationStock([e('2026-12-01', 1, false), e('2026-12-05', 2, true)], 10)).toEqual(
			want
		);
	});
	it('two plain logs on a later day reset to their sum', () => {
		expect(
			replayDurationStock(
				[e('2026-12-01', 1, false), e('2026-12-05', 1, false), e('2026-12-05', 1, false)],
				10
			)
		).toEqual({ stockedOn: '2026-12-05', stockedUnits: 2 });
	});
	it('an add with no prior stock starts fresh', () => {
		expect(replayDurationStock([e('2026-12-01', 3, true)], 11)).toEqual({
			stockedOn: '2026-12-01',
			stockedUnits: 3
		});
	});
});

describe('getPurchase / updatePurchase', () => {
	it('finds a purchase of this supply only', async () => {
		const s = await createSupply(input({ startingQuantity: 20 }), [C1], U1);
		const other = await createSupply(input(), [C1], U1);
		const id = purchase(s, { quantity: 5, costMinor: 1000, currency: 'EUR' });
		await dose(await med(s));
		await correctCount(s, 12, U1, null);
		expect(getPurchase(db, s, id)).toMatchObject({
			costMinor: 1000,
			currency: 'EUR',
			documentId: null
		});
		expect(getPurchase(db, other, id)).toBeUndefined();
		for (const e of (await eventsOf(s)).filter((e) => e.type !== 'purchase'))
			expect(getPurchase(db, s, e.id)).toBeUndefined();
	});

	it('writes the details, a currency only with a cost, and leaves the rest', async () => {
		const s = await createSupply(input(), [C1], U1);
		const id = purchase(s, { quantity: 5, companionId: C1 });
		const supply = await supplyRow(s);
		const [before] = await eventsOf(s);
		const details = { merchant: 'Ganymede', productRef: 'GPS-1', note: 'vet', costMinor: 500 };
		const update = (costMinor: number | null) =>
			db.transaction((tx) =>
				updatePurchase(tx, id, { ...details, costMinor, currency: 'USD', receipt: null })
			);
		update(500);
		expect(await eventsOf(s)).toEqual([{ ...before, ...details, currency: 'USD' }]);
		update(null);
		expect(await eventsOf(s)).toEqual([{ ...before, ...details, costMinor: null }]);
		expect(await supplyRow(s)).toEqual(supply);
	});
});

describe('correctCount', () => {
	it('correcting 20 to 12 records -8 and a new version', async () => {
		const s = await createSupply(input({ startingQuantity: 20 }), [C1], U1);
		const version = (await supplyRow(s)).stockVersion;
		expect(await correctCount(s, 12, U1, 'Spilled')).toBe('corrected');
		const row = await supplyRow(s);
		expect(row.quantity).toBe(12);
		expect(row.stockVersion).not.toBe(version);
		const corr = (await eventsOf(s)).filter((e) => e.type === 'correction');
		expect(corr).toHaveLength(1);
		expect(corr[0]).toMatchObject({ quantityDelta: -8, note: 'Spilled', createdBy: U1 });
	});

	it('correcting to the current value writes nothing and keeps the version', async () => {
		const s = await createSupply(input({ startingQuantity: 20 }), [C1], U1);
		const before = await supplyRow(s);
		expect(await correctCount(s, 20, U1, null)).toBe('unchanged');
		expect(await supplyRow(s)).toEqual(before);
		expect((await eventsOf(s)).filter((e) => e.type === 'correction')).toEqual([]);
	});

	it('compares and records rounded values', async () => {
		const s = await createSupply(input({ startingQuantity: 0.3 }), [C1], U1);
		// 0.1 + 0.2 is 0.30000000000000004 in floating point: the same count.
		expect(await correctCount(s, 0.1 + 0.2, U1, null)).toBe('unchanged');
		expect(await correctCount(s, 0.7, U1, null)).toBe('corrected');
		const [corr] = (await eventsOf(s)).filter((e) => e.type === 'correction');
		expect(corr.quantityDelta).toBe(0.4);
		expect((await supplyRow(s)).quantity).toBe(0.7);
	});

	it('refuses a duration supply or a missing one', async () => {
		const s = await createSupply(durationInput(), [C1], U1);
		expect(await correctCount(s, 3, U1, null)).toBe('notFound');
		expect(await correctCount('nope', 3, U1, null)).toBe('notFound');
	});
});

describe('deleteSupplyEvent', () => {
	it('deleting a purchase of 30 at 10 clamps at 0 and writes a new version', async () => {
		const s = await createSupply(input(), [C1], U1);
		const ev = purchase(s, { quantity: 30 });
		await setQuantity(s, 10);
		const version = (await supplyRow(s)).stockVersion;
		expect(await deleteSupplyEvent(s, ev)).toBe(true);
		const row = await supplyRow(s);
		expect(row.quantity).toBe(0);
		expect(row.stockVersion).not.toBe(version);
		expect(await eventsOf(s)).toEqual([]);
	});

	it('deleting a correction reverses it', async () => {
		const s = await createSupply(input({ startingQuantity: 20 }), [C1], U1);
		await correctCount(s, 12, U1, null);
		const corr = (await eventsOf(s)).find((e) => e.type === 'correction')!;
		expect(await deleteSupplyEvent(s, corr.id)).toBe(true);
		expect((await supplyRow(s)).quantity).toBe(20);
	});

	it('deleting the latest purchase of a duration supply moves stocked_on back, then clears it', async () => {
		const s = await createSupply(durationInput(), [C1], U1);
		const first = purchase(s, { date: '2026-11-01' });
		const latest = purchase(s, { date: '2026-11-05' });
		expect((await supplyRow(s)).stockedOn).toBe('2026-11-05');
		expect(await deleteSupplyEvent(s, latest)).toBe(true);
		expect((await supplyRow(s)).stockedOn).toBe('2026-11-01');
		expect(await deleteSupplyEvent(s, first)).toBe(true);
		expect((await supplyRow(s)).stockedOn).toBeNull();
	});

	it('refuses a use event and an event of another supply', async () => {
		const s = await createSupply(input({ startingQuantity: 5 }), [C1], U1);
		const other = await createSupply(input({ startingQuantity: 5 }), [C1], U1);
		await dose(await med(s));
		const use = (await eventsOf(s)).find((e) => e.type === 'use')!;
		const buy = (await eventsOf(s)).find((e) => e.type === 'purchase')!;
		const version = (await supplyRow(s)).stockVersion;
		expect(await deleteSupplyEvent(s, use.id)).toBe(false);
		expect(await deleteSupplyEvent(other, buy.id)).toBe(false);
		expect(await deleteSupplyEvent(s, 'nope')).toBe(false);
		expect((await eventsOf(s)).length).toBe(2);
		expect(await supplyRow(s)).toMatchObject({ quantity: 4, stockVersion: version });
	});
});

describe('updateSupply / deleteSupply / getSupplyForCompanion', () => {
	it('updates fields and companions but never kind or quantity', async () => {
		const s = await createSupply(input({ startingQuantity: 9 }), [C1], U1);
		const ok = await updateSupply(
			s,
			input({ name: 'Carprofen 75', startingQuantity: 50, lowStockAt: 3, notes: 'Vet refill' }),
			[C2]
		);
		expect(ok).toBe(true);
		expect(await supplyRow(s)).toMatchObject({
			name: 'Carprofen 75',
			quantity: 9,
			lowStockAt: 3,
			notes: 'Vet refill',
			kind: 'counted'
		});
		expect(await getSupplyForCompanion(C1, s)).toBeUndefined();
		expect((await getSupplyForCompanion(C2, s))?.id).toBe(s);
		expect(await updateSupply(s, durationInput(), [C2])).toBe(false);
		expect((await supplyRow(s)).kind).toBe('counted');
		expect(await updateSupply('nope', input(), [C1])).toBe(false);
	});

	it('removing a pet unlinks that pet’s medications from the supply', async () => {
		const s = await createSupply(input({ startingQuantity: 9 }), [C1, C2], U1);
		const ein = await med(s);
		const edward = `m-sup-${++n}`;
		await db.insert(schema.medications).values({
			id: edward,
			companionId: C2,
			name: 'Carprofen',
			startedOn: '2026-01-01',
			supplyId: s,
			doseUnits: 2
		});
		expect(await updateSupply(s, input(), [C2])).toBe(true);
		const supplyOf = async (id: string) =>
			(await db.query.medications.findFirst({ where: eq(schema.medications.id, id) }))?.supplyId;
		expect(await supplyOf(ein)).toBeNull();
		expect(await supplyOf(edward)).toBe(s);
	});

	it('getSupplyForCompanion is undefined unless linked', async () => {
		const s = await createSupply(input(), [C1], U1);
		expect((await getSupplyForCompanion(C1, s))?.name).toBe('Carprofen');
		expect(await getSupplyForCompanion(C2, s)).toBeUndefined();
		expect(await getSupplyForCompanion(C1, 'nope')).toBeUndefined();
	});

	it('deleting a supply unlinks its medications and Given keeps working', async () => {
		const s = await createSupply(input({ startingQuantity: 5 }), [C1], U1);
		const m = await med(s);
		expect(await deleteSupply(s, 'en')).toBe(true);
		expect(await deleteSupply(s, 'en')).toBe(false);
		const medication = await db.query.medications.findFirst({
			where: eq(schema.medications.id, m)
		});
		expect(medication?.supplyId).toBeNull();
		const res = await logDose(m, { id: U1 }, { now: NOW });
		expect(res).toMatchObject({ completedReminderId: null });
		expect(await eventsOf(s)).toEqual([]);
	});
});

describe('purchase pets', () => {
	const ACTIVE = 'c-pets-active';
	const ARCHIVED = 'c-pets-archived';
	const UNDATED = 'c-pets-undated';

	beforeAll(async () => {
		await db.insert(schema.companions).values([
			{ id: ACTIVE, name: 'Active' },
			{
				id: ARCHIVED,
				name: 'Archived',
				isActive: false,
				// What the archive form stores for 2026-06-10.
				archivedAt: new Date(Date.UTC(2026, 5, 10))
			},
			{ id: UNDATED, name: 'Undated', isActive: false }
		]);
	});

	async function petsOf(eventId: string) {
		const rows = await db
			.select({ id: schema.supplyPurchaseCompanions.companionId })
			.from(schema.supplyPurchaseCompanions)
			.where(eq(schema.supplyPurchaseCompanions.eventId, eventId));
		return rows.map((r) => r.id).sort();
	}

	it('records the linked pets not archived before the purchase date', async () => {
		const s = await createSupply(input(), [ACTIVE, ARCHIVED, UNDATED], U1);
		expect(await petsOf(purchase(s, { date: '2026-06-09', quantity: 1 }))).toEqual([
			ACTIVE,
			ARCHIVED
		]);
		expect(await petsOf(purchase(s, { date: '2026-06-10', quantity: 1 }))).toEqual([
			ACTIVE,
			ARCHIVED
		]);
		expect(await petsOf(purchase(s, { date: '2026-06-11', quantity: 1 }))).toEqual([ACTIVE]);
	});

	it('records every linked pet when nobody would be left', async () => {
		const s = await createSupply(input(), [ARCHIVED, UNDATED], U1);
		const ev = purchase(s, { date: '2026-06-11', quantity: 1 });
		expect(await petsOf(ev)).toEqual([ARCHIVED, UNDATED]);
	});

	it('gives a new supply’s first purchase its pets', async () => {
		const s = await createSupply(input({ startingQuantity: 3 }), [C1, C2], U1);
		const [first] = await eventsOf(s);
		expect(await petsOf(first.id)).toEqual([C1, C2]);
	});

	it('linking a new pet leaves earlier purchases alone', async () => {
		const s = await createSupply(input(), [C1], U1);
		const ev = purchase(s, { quantity: 1 });
		expect(await updateSupply(s, input(), [C1, C2])).toBe(true);
		expect(await petsOf(ev)).toEqual([C1]);
	});
});

describe('supply category', () => {
	it('is saved and can change without touching the stock version', async () => {
		const s = await createSupply(durationInput({ category: 'food' }), [C1], U1);
		purchase(s);
		const before = await supplyRow(s);
		expect(before.category).toBe('food');
		expect(await updateSupply(s, durationInput({ category: 'treats' }), [C1])).toBe(true);
		const after = await supplyRow(s);
		expect(after.category).toBe('treats');
		expect(after.stockVersion).toBe(before.stockVersion);
	});
});

describe('deleteSupply keeps what was paid', () => {
	const expensesTitled = (title: string) =>
		db.query.expenses.findMany({
			where: eq(schema.expenses.title, title),
			with: { lines: true, companions: true }
		});

	it('copies each purchase with a cost above 0 into an expense', async () => {
		await db.insert(schema.documents).values({
			id: 'doc-kept',
			companionId: C1,
			filename: 'kept.pdf',
			storageKey: 'kept',
			title: 'Receipt',
			mimeType: 'application/pdf'
		});
		const s = await createSupply(input({ name: 'Kept food', category: 'food' }), [C1, C2], U1);
		purchase(s, {
			date: '2026-11-03',
			quantity: 1,
			costMinor: 2400,
			currency: 'EUR',
			documentId: 'doc-kept',
			companionId: C1,
			note: 'Chewy'
		});
		purchase(s, { quantity: 1, costMinor: 0 });
		purchase(s, { quantity: 1 });
		// The pets on the purchase win over the supply's links at delete time.
		await updateSupply(s, input({ name: 'Kept food', category: 'food' }), [C1]);

		expect(await deleteSupply(s, 'en')).toBe(true);
		const kept = await expensesTitled('Kept food');
		expect(kept).toHaveLength(1);
		expect(kept[0]).toMatchObject({
			title: 'Kept food',
			merchant: null,
			spentOn: '2026-11-03',
			currency: 'EUR',
			documentId: 'doc-kept',
			healthEventId: null,
			note: 'Chewy',
			createdBy: U1
		});
		expect(kept[0].lines).toMatchObject([{ category: 'food', amountMinor: 2400 }]);
		expect(kept[0].companions.map((c) => c.companionId).sort()).toEqual([C1, C2]);
	});

	it.each([
		['en', 'Two bags', 'Product reference: GPS-4471\nTwo bags'],
		['en', null, 'Product reference: GPS-4471'],
		['de', 'Two bags', 'Produktreferenz: GPS-4471\nTwo bags']
	] as const)(
		'keeps the store and puts the reference first in the note (%s, %s)',
		async (locale, note, kept) => {
			const name = `Referenced ${locale} ${note}`;
			const s = await createSupply(input({ name }), [C1], U1);
			purchase(s, {
				quantity: 1,
				costMinor: 100,
				note,
				merchant: 'Ganymede',
				productRef: 'GPS-4471'
			});
			expect(await deleteSupply(s, locale)).toBe(true);
			const [expense] = await expensesTitled(name);
			expect(expense).toMatchObject({ merchant: 'Ganymede', note: kept });
		}
	);

	it('leaves the note alone without a reference', async () => {
		const s = await createSupply(input({ name: 'No reference' }), [C1], U1);
		purchase(s, { quantity: 1, costMinor: 100, note: 'Two bags', merchant: 'Ganymede' });
		expect(await deleteSupply(s, 'en')).toBe(true);
		const [expense] = await expensesTitled('No reference');
		expect(expense).toMatchObject({ merchant: 'Ganymede', note: 'Two bags' });
	});

	it('keeps a full-length note whole after the reference', async () => {
		const note = 'n'.repeat(MAX_NOTE_LEN);
		const s = await createSupply(input({ name: 'Long note' }), [C1], U1);
		purchase(s, { quantity: 1, costMinor: 100, note, productRef: 'GPS-4471' });
		expect(await deleteSupply(s, 'en')).toBe(true);
		const [expense] = await expensesTitled('Long note');
		expect(expense.note).toBe(`Product reference: GPS-4471\n${note}`);
	});

	it('uses the supply’s links for a purchase with no pets recorded', async () => {
		const s = await createSupply(input({ name: 'Unrecorded' }), [C2], U1);
		await db.insert(schema.supplyEvents).values({
			id: 'ev-unrecorded',
			supplyId: s,
			type: 'purchase',
			at: NOW,
			costMinor: 500,
			currency: 'USD'
		});
		expect(await deleteSupply(s, 'en')).toBe(true);
		const [kept] = await expensesTitled('Unrecorded');
		expect(kept.companions.map((c) => c.companionId)).toEqual([C2]);
	});

	it('keeps the supply and copies nothing when a copy fails', async () => {
		const s = await createSupply(input({ name: 'Stays' }), [C1], U1);
		purchase(s, { quantity: 1, costMinor: 100 });
		purchase(s, { quantity: 1, costMinor: 200 });
		copy.failOn = 2;
		copy.calls = 0;
		try {
			await expect(deleteSupply(s, 'en')).rejects.toThrow('copy failed');
		} finally {
			copy.failOn = 0;
		}
		expect((await supplyRow(s))?.name).toBe('Stays');
		expect(await eventsOf(s)).toHaveLength(2);
		expect(await expensesTitled('Stays')).toEqual([]);
	});
});

describe('parseUnits', () => {
	it('defaults blank to 1 and accepts whole numbers up to the cap', () => {
		expect(parseUnits('')).toBe(1);
		expect(parseUnits(null)).toBe(1);
		expect(parseUnits('2')).toBe(2);
		expect(parseUnits('999')).toBe(999);
		expect(parseUnits(' 3 ')).toBe(3);
		expect(parseUnits('007')).toBe(7);
	});

	it.each(['0', '1000', '1.5', '-1', 'abc'])('rejects %s', (raw) => {
		expect(parseUnits(raw)).toBe('invalid');
	});
});

describe('parseSupplyForm', () => {
	const TODAY = '2026-11-09';
	function form(o: Record<string, string | string[]>) {
		const fd = new FormData();
		for (const [k, v] of Object.entries(o)) {
			for (const one of Array.isArray(v) ? v : [v]) fd.append(k, one);
		}
		return fd;
	}
	const counted = (o: Record<string, string | string[]> = {}) =>
		form({
			name: ' Carprofen ',
			kind: 'counted',
			unit: 'tablets',
			startingQuantity: '30',
			alertsEnabled: 'on',
			runOutLeadDays: '7,3',
			expiryLeadDays: '14',
			companionIds: [C1, C2],
			...o
		});

	it('parses a counted supply', () => {
		const res = parseSupplyForm(counted({ lowStockAt: '5', expiresOn: '2027-01-01' }), TODAY);
		expect(res).toEqual({
			ok: true,
			value: {
				name: 'Carprofen',
				kind: 'counted',
				category: 'other',
				unit: 'tablets',
				startingQuantity: 30,
				firstPurchaseDate: null,
				firstPurchaseUnits: null,
				lastsDays: null,
				expiresOn: '2027-01-01',
				alertsEnabled: true,
				runOutLeadDays: '7,3',
				expiryLeadDays: '14',
				lowStockAt: 5,
				notes: null
			},
			companionIds: [C1, C2]
		});
	});

	it('reads the category, taking a missing or blank one as other', () => {
		expect(parseSupplyForm(counted({ category: 'food' }), TODAY)).toMatchObject({
			value: { category: 'food' }
		});
		expect(parseSupplyForm(counted(), TODAY)).toMatchObject({ value: { category: 'other' } });
		expect(parseSupplyForm(counted({ category: '' }), TODAY)).toMatchObject({
			value: { category: 'other' }
		});
		expect(parseSupplyForm(counted({ category: 'rent' }), TODAY)).toEqual({
			ok: false,
			error: 'error.invalidCategory'
		});
	});

	it('parses a duration supply; cleared leads and an unchecked toggle turn warnings off', () => {
		const res = parseSupplyForm(
			form({
				name: 'Food',
				kind: 'duration',
				lastsDays: '30',
				firstPurchaseDate: TODAY,
				runOutLeadDays: '',
				expiryLeadDays: '',
				companionIds: C1
			}),
			TODAY
		);
		expect(res).toMatchObject({
			ok: true,
			value: {
				kind: 'duration',
				unit: null,
				lastsDays: 30,
				firstPurchaseDate: TODAY,
				startingQuantity: null,
				lowStockAt: null,
				alertsEnabled: false,
				runOutLeadDays: null,
				expiryLeadDays: null
			},
			companionIds: [C1]
		});
	});

	it('reads the first purchase units for a duration supply and ignores them when counted', () => {
		const dur = (units: string) =>
			form({
				name: 'Food',
				kind: 'duration',
				lastsDays: '30',
				firstPurchaseUnits: units,
				companionIds: C1
			});
		expect(parseSupplyForm(dur('3'), TODAY)).toMatchObject({
			ok: true,
			value: { firstPurchaseUnits: 3 }
		});
		expect(parseSupplyForm(dur(''), TODAY)).toMatchObject({
			ok: true,
			value: { firstPurchaseUnits: 1 }
		});
		expect(parseSupplyForm(dur('0'), TODAY)).toEqual({
			ok: false,
			error: 'error.invalidPurchaseUnits',
			vars: { max: 999 }
		});
		expect(parseSupplyForm(counted({ firstPurchaseUnits: '5' }), TODAY)).toMatchObject({
			ok: true,
			value: { firstPurchaseUnits: null }
		});
	});

	it('accepts a comma decimal for half tablets', () => {
		const res = parseSupplyForm(counted({ startingQuantity: '12,5' }), TODAY);
		expect(res.ok && res.value.startingQuantity).toBe(12.5);
	});

	it.each([
		['no companions', counted({ companionIds: [] }), 'error.noCompanionsSelected'],
		['no name', counted({ name: '  ' }), 'error.nameRequired'],
		['a long name', counted({ name: 'x'.repeat(201) }), 'error.supplyNameTooLong'],
		['an unknown kind', counted({ kind: 'bulk' }), 'error.invalidSupplyKind'],
		['a negative quantity', counted({ startingQuantity: '-1' }), 'error.invalidQuantity'],
		['a junk low-stock count', counted({ lowStockAt: 'lots' }), 'error.invalidQuantity'],
		['an exponent', counted({ startingQuantity: '1e2' }), 'error.invalidQuantity'],
		['a hex count', counted({ lowStockAt: '0x10' }), 'error.invalidQuantity'],
		['a lead of 91', counted({ runOutLeadDays: '91' }), 'error.invalidLeadDays'],
		['four leads', counted({ expiryLeadDays: '1,2,3,7' }), 'error.tooManyLeadDays'],
		['a bad expiry', counted({ expiresOn: '2026-02-30' }), 'error.invalidDate'],
		[
			'lasts 0 days',
			form({ name: 'Food', kind: 'duration', lastsDays: '0', companionIds: C1 }),
			'error.invalidLastsDays'
		],
		[
			'lasts 366 days',
			form({ name: 'Food', kind: 'duration', lastsDays: '366', companionIds: C1 }),
			'error.invalidLastsDays'
		],
		[
			'a future bought-on date for a counted start',
			form({
				name: 'Pills',
				kind: 'counted',
				startingQuantity: '5',
				firstPurchaseDate: '2026-11-10',
				companionIds: C1
			}),
			'error.purchaseInFuture'
		],
		[
			'a future first purchase',
			form({
				name: 'Food',
				kind: 'duration',
				lastsDays: '30',
				firstPurchaseDate: '2026-11-10',
				companionIds: C1
			}),
			'error.purchaseInFuture'
		]
	])('rejects %s', (_label, fd, error) => {
		expect(parseSupplyForm(fd, TODAY)).toEqual({ ok: false, error });
	});

	it('caps the starting and low-stock counts at MAX_SUPPLY_QUANTITY', () => {
		const tooLarge = { ok: false, error: 'error.quantityTooLarge', vars: { max: 100000 } };
		expect(parseSupplyForm(counted({ startingQuantity: '100000.5' }), TODAY)).toEqual(tooLarge);
		expect(parseSupplyForm(counted({ lowStockAt: '100001' }), TODAY)).toEqual(tooLarge);
		expect(parseSupplyForm(counted({ startingQuantity: '100000' }), TODAY).ok).toBe(true);
	});
});

describe('loadSupplyStates', () => {
	const TODAY = '2026-11-09';
	const C3 = 'c-sup-3';
	const C4 = 'c-sup-4';
	beforeAll(async () => {
		await db.insert(schema.companions).values([
			{ id: C3, name: 'Faye' },
			{ id: C4, name: 'Vicious', isActive: false }
		]);
	});

	async function medOn(supplyId: string, doseUnits: number, endedOn: string | null = null) {
		const id = `m-sup-${++n}`;
		await db.insert(schema.medications).values({
			id,
			companionId: C3,
			name: 'Carprofen',
			startedOn: '2026-01-01',
			endedOn,
			supplyId,
			doseUnits
		});
		return id;
	}
	async function reminder(
		medicationId: string,
		o: Partial<typeof schema.reminders.$inferInsert> = {}
	) {
		await db.insert(schema.reminders).values({
			id: `r-sup-${++n}`,
			companionId: C3,
			title: 'Dose',
			type: 'medication',
			dueAt: new Date(2026, 10, 10, 8, 0, 0),
			isRecurring: true,
			recurrenceUnit: 'day',
			recurrenceInterval: 1,
			recurrenceAnchor: 'interval',
			medicationId,
			...o
		});
	}

	it('counts each open recurring series of an active medication once', async () => {
		const s = await createSupply(input({ startingQuantity: 30 }), [C3, C2], U1);
		const daily = await medOn(s, 1);
		// Two open occurrences of one series count once.
		await reminder(daily, { seriesId: 'ser-a' });
		await reminder(daily, { seriesId: 'ser-a', dueAt: new Date(2026, 10, 11, 8, 0, 0) });
		// Completed series and one-off reminders don't count.
		await reminder(daily, { completedAt: NOW });
		await reminder(daily, {
			isRecurring: false,
			recurrenceUnit: null,
			recurrenceInterval: null,
			recurrenceAnchor: null
		});
		// 2 units once a week.
		await reminder(await medOn(s, 2), { recurrenceUnit: 'week' });
		// An ended medication doesn't count.
		await reminder(await medOn(s, 5, '2026-11-08'));

		const [state] = await loadSupplyStates({ companionId: C3, today: TODAY });
		const days = Math.floor(30 / (1 + 2 / 7));
		expect(state).toMatchObject({
			id: s,
			quantity: 30,
			daysLeft: days,
			runOutOn: `2026-12-${String(9 + days - 30).padStart(2, '0')}`,
			runOutLeads: [7],
			expiryLeads: [14],
			runningLow: false,
			expiring: false,
			stockVersion: (await supplyRow(s)).stockVersion,
			runOutAlerted: null,
			lowAlerted: null,
			expiryAlerted: null
		});
		// Every linked pet, by name, even when filtered to one.
		expect(state.companions).toEqual([
			{ id: C2, name: 'Edward', isActive: true },
			{ id: C3, name: 'Faye', isActive: true }
		]);
	});

	it('projects a duration supply and flags attention', async () => {
		const s = await createSupply(
			durationInput({ firstPurchaseDate: '2026-10-15', lastsDays: 30, expiresOn: '2026-11-20' }),
			[C3],
			U1
		);
		const state = (await loadSupplyStates({ companionId: C3, today: TODAY })).find(
			(x) => x.id === s
		);
		expect(state).toMatchObject({
			runOutOn: '2026-11-14',
			daysLeft: 5,
			runningLow: true,
			expiring: true
		});
	});

	it('a far-off run-out loads capped instead of throwing', async () => {
		// Written past the input caps, as an older row or a direct edit could be.
		const huge = await createSupply(input({ name: 'Huge' }), [C3], U1);
		await setQuantity(huge, 3_000_000);
		await reminder(await medOn(huge, 1));
		const tiny = await createSupply(input({ name: 'Tiny', startingQuantity: 300 }), [C3], U1);
		await reminder(await medOn(tiny, 0.0001));
		const states = await loadSupplyStates({ companionId: C3, today: TODAY });
		for (const id of [huge, tiny]) {
			expect(states.find((x) => x.id === id)).toMatchObject({
				daysLeft: 3650,
				runOutOn: '2036-11-06'
			});
		}
	});

	it('filters by companion, warnings and active pets', async () => {
		const on = await createSupply(input({ name: 'On' }), [C3], U1);
		const off = await createSupply(input({ name: 'Off', alertsEnabled: false }), [C3], U1);
		const archived = await createSupply(input({ name: 'Archived' }), [C4], U1);
		const ids = async (o: Partial<Parameters<typeof loadSupplyStates>[0]>) =>
			(await loadSupplyStates({ today: TODAY, ...o })).map((x) => x.id);

		expect(await ids({})).toEqual(expect.arrayContaining([on, off, archived]));
		expect(await ids({ companionId: C3 })).toEqual(expect.arrayContaining([on, off]));
		expect(await ids({ companionId: C3 })).not.toContain(archived);
		expect(await ids({ alertsOnly: true })).not.toContain(off);
		expect(await ids({ activeOnly: true })).not.toContain(archived);
		expect(await ids({ activeOnly: true })).toContain(on);
	});
});

describe('companionHasSupplies', () => {
	it('is true once a supply is linked to the companion, shared ones included', async () => {
		const c = 'c-sup-has';
		await db.insert(schema.companions).values({ id: c, name: 'Julia' });
		expect(await companionHasSupplies(c)).toBe(false);
		const id = await createSupply(input({ name: 'Shared' }), [C1, c], U1);
		expect(await companionHasSupplies(c)).toBe(true);
		await deleteSupply(id, 'en');
		expect(await companionHasSupplies(c)).toBe(false);
	});
});

describe('listSupplyMedications', () => {
	it("lists each pet's medications on a shared supply, active first, with ended ones marked", async () => {
		const shared = await createSupply(input({ name: 'Shared tabs' }), [C1, C2], U1);
		const other = await createSupply(input({ name: 'Other tabs' }), [C1], U1);
		const add = async (
			id: string,
			companionId: string,
			name: string,
			supplyId: string,
			endedOn: string | null = null
		) =>
			db
				.insert(schema.medications)
				.values({ id, companionId, name, startedOn: '2026-01-01', endedOn, supplyId });
		await add('m-lsm-1', C2, 'Zeta', shared);
		await add('m-lsm-2', C1, 'Alpha', shared, '2026-01-31');
		await add('m-lsm-3', C1, 'Beta', shared, '2026-11-09');
		await add('m-lsm-4', C1, 'Elsewhere', other);

		expect(await listSupplyMedications(shared, '2026-11-09')).toEqual([
			{
				id: 'm-lsm-3',
				name: 'Beta',
				companionId: C1,
				companionName: 'Ein',
				endedOn: '2026-11-09',
				active: true
			},
			{
				id: 'm-lsm-1',
				name: 'Zeta',
				companionId: C2,
				companionName: 'Edward',
				endedOn: null,
				active: true
			},
			{
				id: 'm-lsm-2',
				name: 'Alpha',
				companionId: C1,
				companionName: 'Ein',
				endedOn: '2026-01-31',
				active: false
			}
		]);
		expect(
			await listSupplyMedications(
				await createSupply(input({ name: 'Unused' }), [C1], U1),
				'2026-11-09'
			)
		).toEqual([]);
	});
});
