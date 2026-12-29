import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import sharp from 'sharp';
import { db, schema } from '#lib/server/db/index.js';
import { MAX_DOCUMENTS_PER_COMPANION } from '#lib/server/env.js';
import { addDaysYmd, localDateISO } from '#lib/date.js';
import { t } from '#lib/i18n/index.js';
import { MAX_NOTE_LEN } from '#lib/textLimits.js';
import { setCurrency } from './app-settings';
import { applyDoseStock, createSupply, updateSupply, type SupplyInput } from './supplies';
import { supplyOwnerOnly } from './supply-actions';
import { actions as newActions } from '../../routes/(app)/(companion)/[companionId]/supplies/new/+page.server';
import { actions as detailActions } from '../../routes/(app)/(companion)/[companionId]/supplies/[id]/+page.server';
import { actions as editActions } from '../../routes/(app)/(companion)/[companionId]/supplies/[id]/edit/+page.server';

// Receipts go to an in-memory store, so a test can see what was put and removed.
// `duringPut` runs while a file is being stored, for what another user does meanwhile.
const store = vi.hoisted(() => ({
	puts: [] as string[],
	deletes: [] as string[],
	duringPut: null as (() => Promise<unknown>) | null
}));
vi.mock('#lib/server/storage/index.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('#lib/server/storage/index.js')>();
	const backend = {
		provider: 'local',
		put: async ({ key }: { key: string }) => {
			store.puts.push(key);
			await store.duringPut?.();
			return { key };
		},
		get: async () => null,
		delete: async (key: string) => {
			store.deletes.push(key);
		}
	};
	return { ...actual, getStorage: () => backend, STORAGE_BACKEND: 'local' };
});

const EIN = 'sa-ein';
const ED = 'sa-ed';
const OTHER = 'sa-other';
const GONE = 'sa-gone';
const CAPPED = 'sa-capped';
const USER = 'sa-user';

type Fields = Record<string, string | string[] | File>;

function form(fields: Fields) {
	const fd = new FormData();
	for (const [k, v] of Object.entries(fields)) {
		for (const item of Array.isArray(v) ? v : [v]) fd.append(k, item);
	}
	return fd;
}

type Result = { status?: number; location?: string; data?: { error?: string; values?: unknown } };
type Action = (e: never) => Promise<unknown>;

/** Runs an action; a redirect comes back as { status, location } instead of throwing. */
async function call(
	action: unknown,
	fields: Fields,
	opts: { role?: string; id?: string; companionId?: string; locale?: string } = {}
): Promise<Result> {
	const event = {
		request: { formData: async () => form(fields) },
		params: { companionId: opts.companionId ?? EIN, id: opts.id ?? '' },
		locals: { user: { id: USER, role: opts.role ?? 'member' }, locale: opts.locale ?? 'en' }
	};
	try {
		return ((await (action as Action)(event as never)) ?? {}) as Result;
	} catch (e) {
		const r = e as { status?: number; location?: string };
		if (r && typeof r.status === 'number' && r.location) return r;
		throw e;
	}
}

function input(p: Partial<SupplyInput> = {}): SupplyInput {
	return {
		name: 'Carprofen',
		kind: 'counted',
		category: 'other',
		unit: 'tablets',
		startingQuantity: 10,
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

const supplyRow = async (id: string) =>
	db.query.supplies.findFirst({ where: eq(schema.supplies.id, id) });
const purchases = (id: string) =>
	db.query.supplyEvents.findMany({ where: eq(schema.supplyEvents.supplyId, id) });
const linksOf = async (id: string) =>
	(
		await db.query.supplyCompanions.findMany({ where: eq(schema.supplyCompanions.supplyId, id) })
	).map((l) => l.companionId);

const png = async () =>
	new File(
		[
			new Uint8Array(
				await sharp({ create: { width: 4, height: 4, channels: 3, background: '#fff' } })
					.png()
					.toBuffer()
			)
		],
		'receipt.png',
		{ type: 'image/png' }
	);
const docsOf = (companionId: string) =>
	db.query.documents.findMany({ where: eq(schema.documents.companionId, companionId) });

const counted = {
	name: 'Flea tablets',
	kind: 'counted',
	category: 'other',
	unit: 'tablets',
	startingQuantity: '6',
	runOutLeadDays: '7',
	expiryLeadDays: '14',
	alertsEnabled: 'on'
};

describe('supply actions', () => {
	beforeAll(async () => {
		await db.insert(schema.users).values({
			id: USER,
			username: USER,
			displayName: 'SA',
			role: 'member'
		} as typeof schema.users.$inferInsert);
		await db.insert(schema.companions).values([
			{ id: EIN, name: 'Ein' },
			{ id: ED, name: 'Edward' },
			{ id: OTHER, name: 'Other' },
			{ id: GONE, name: 'Gone', isActive: false },
			{ id: CAPPED, name: 'Capped' }
		] as (typeof schema.companions.$inferInsert)[]);
		await db.insert(schema.documents).values(
			Array.from({ length: MAX_DOCUMENTS_PER_COMPANION }, (_, i) => ({
				id: `sa-doc-${i}`,
				companionId: CAPPED,
				filename: `sa-doc-${i}.pdf`,
				provider: 'local' as const,
				storageKey: `documents/${CAPPED}/sa-doc-${i}.pdf`,
				title: `Doc ${i}`,
				category: 'other' as const,
				mimeType: 'application/pdf',
				uploadedBy: USER
			}))
		);
	});
	beforeEach(() => {
		store.puts.length = 0;
		store.deletes.length = 0;
		store.duringPut = null;
	});

	it('supplyOwnerOnly refuses caretakers, archived pets and supplies of another pet', async () => {
		const mine = await createSupply(input(), [EIN], USER);
		const theirs = await createSupply(input(), [OTHER], USER);
		const archived = await createSupply(input(), [GONE], USER);
		const locals = (role = 'member') => ({ user: { id: USER, role }, locale: 'en' }) as never;
		expect(await supplyOwnerOnly(locals(), EIN, mine)).toBeNull();
		expect((await supplyOwnerOnly(locals('caretaker'), EIN, mine))?.status).toBe(403);
		expect((await supplyOwnerOnly(locals(), EIN, theirs))?.status).toBe(404);
		expect((await supplyOwnerOnly(locals(), GONE, archived))?.status).toBe(403);
	});

	it('create and edit save the category, and a failed create echoes it', async () => {
		const failed = await call(newActions.create, {
			...counted,
			name: '',
			category: 'food',
			companionIds: EIN
		});
		expect(failed.data?.values).toMatchObject({ category: 'food' });

		const made = await call(newActions.create, {
			...counted,
			category: 'food',
			companionIds: EIN
		});
		const id = made.location!.split('/').pop()!;
		expect((await supplyRow(id))?.category).toBe('food');

		await call(editActions.update, { ...counted, category: 'medical', companionIds: EIN }, { id });
		expect((await supplyRow(id))?.category).toBe('medical');
	});

	it('purchase adds to the count and stores the cost in minor units', async () => {
		const id = await createSupply(input(), [EIN], USER);
		const res = await call(
			detailActions.purchase,
			{ date: localDateISO(), quantity: '5', cost: '12.50', currency: 'USD', note: 'vet' },
			{ id }
		);
		expect(res.status).toBeUndefined();
		expect((await supplyRow(id))?.quantity).toBe(15);
		const bought = (await purchases(id)).find((e) => e.costMinor !== null);
		expect(bought).toMatchObject({ costMinor: 1250, currency: 'USD', note: 'vet' });
	});

	it('purchase refuses a cost typed in another currency, and saves without a cost', async () => {
		const id = await createSupply(input(), [EIN], USER);
		const typed = { date: localDateISO(), quantity: '5', currency: 'EUR' };
		// The second is no valid amount either, but the currency is the reason to give.
		for (const cost of ['12.50', '1.234']) {
			const res = await call(
				detailActions.purchase,
				{ ...typed, cost, receipt: await png() },
				{ id }
			);
			expect(res).toMatchObject({
				status: 400,
				data: {
					error:
						'The household currency changed while this form was open. Check the amounts and save again.'
				}
			});
		}
		expect(store.puts).toEqual([]);
		expect(await purchases(id)).toHaveLength(1);
		expect((await supplyRow(id))?.quantity).toBe(10);

		const free = await call(detailActions.purchase, { ...typed, cost: ' ' }, { id });
		expect(free.status).toBeUndefined();
		expect((await supplyRow(id))?.quantity).toBe(15);
	});

	it('purchase stores the store and product reference', async () => {
		const id = await createSupply(input({ startingQuantity: null }), [EIN], USER);
		const res = await call(
			detailActions.purchase,
			{ date: localDateISO(), quantity: '5', merchant: ' Ganymede ', productRef: 'GPS-1' },
			{ id }
		);
		expect(res.status).toBeUndefined();
		const [bought] = await purchases(id);
		expect(bought).toMatchObject({ merchant: 'Ganymede', productRef: 'GPS-1' });
	});

	it('create stores the store and product reference on the first purchase', async () => {
		const res = await call(newActions.create, {
			...counted,
			merchant: 'Ganymede',
			productRef: 'GPS-1',
			companionIds: EIN
		});
		const [bought] = await purchases(res.location!.split('/').pop()!);
		expect(bought).toMatchObject({ merchant: 'Ganymede', productRef: 'GPS-1' });
	});

	describe('purchase units', () => {
		const durationInput = () =>
			input({
				name: 'Kibble',
				kind: 'duration',
				unit: null,
				startingQuantity: null,
				lastsDays: 30,
				firstPurchaseDate: addDaysYmd(localDateISO(), -10)
			});

		it('records the units of a duration purchase', async () => {
			const id = await createSupply(durationInput(), [EIN], USER);
			const res = await call(detailActions.purchase, { date: localDateISO(), units: '2' }, { id });
			expect(res.status).toBeUndefined();
			const events = await purchases(id);
			expect(events.filter((e) => e.quantityDelta === 2)).toHaveLength(1);
		});

		it('refuses units outside 1 to 999', async () => {
			const id = await createSupply(durationInput(), [EIN], USER);
			const res = await call(detailActions.purchase, { date: localDateISO(), units: '0' }, { id });
			expect(res.status).toBe(400);
			expect(res.data?.error).toBe('Enter a whole number from 1 to 999.');
			expect(await purchases(id)).toHaveLength(1);
		});

		it('stacks an add-to-stock purchase onto stock that is left', async () => {
			const id = await createSupply(durationInput(), [EIN], USER);
			expect((await supplyRow(id))?.stockedUnits).toBe(1);
			const res = await call(
				detailActions.purchase,
				{ date: localDateISO(), units: '2', addsToStock: 'on' },
				{ id }
			);
			expect(res.status).toBeUndefined();
			expect((await supplyRow(id))?.stockedUnits).toBe(3);
		});

		it('resets the stock window on a later purchase without addsToStock', async () => {
			const id = await createSupply(durationInput(), [EIN], USER);
			await call(detailActions.purchase, { date: localDateISO(), units: '4' }, { id });
			const row = await supplyRow(id);
			expect(row).toMatchObject({ stockedOn: localDateISO(), stockedUnits: 4 });
		});

		it('records 1 unit when units is blank', async () => {
			const id = await createSupply(durationInput(), [EIN], USER);
			await call(detailActions.purchase, { date: localDateISO(), units: '' }, { id });
			const deltas = (await purchases(id)).map((e) => e.quantityDelta);
			expect(deltas).toEqual([1, 1]);
		});

		it('ignores units and addsToStock for a counted supply', async () => {
			const id = await createSupply(input(), [EIN], USER);
			const res = await call(
				detailActions.purchase,
				{ date: localDateISO(), quantity: '5', units: '0', addsToStock: 'on' },
				{ id }
			);
			expect(res.status).toBeUndefined();
			expect((await supplyRow(id))?.quantity).toBe(15);
		});
	});

	describe('purchase with a receipt', () => {
		it('files the receipt under the pet and links it to the purchase', async () => {
			const id = await createSupply(input({ name: 'Receipted' }), [EIN], USER);
			const date = localDateISO();
			const res = await call(
				detailActions.purchase,
				{ date, quantity: '5', receipt: await png() },
				{ id }
			);
			expect(res.status).toBeUndefined();
			const [doc] = (await docsOf(EIN)).filter((d) => d.title === 'Receipt: Receipted');
			expect(doc).toMatchObject({
				category: 'receipt',
				documentDate: date,
				mimeType: 'image/png',
				originalName: 'receipt.png',
				uploadedBy: USER
			});
			expect(store.puts).toEqual([doc.storageKey]);
			const bought = (await purchases(id)).find((e) => e.documentId !== null);
			expect(bought).toMatchObject({ documentId: doc.id, companionId: EIN, quantityDelta: 5 });
			expect((await supplyRow(id))?.quantity).toBe(15);
		});

		it('at the document cap refuses the purchase and removes the stored receipt', async () => {
			const id = await createSupply(input({ name: 'Over cap' }), [CAPPED], USER);
			const before = await supplyRow(id);
			const res = await call(
				detailActions.purchase,
				{ date: localDateISO(), quantity: '5', receipt: await png() },
				{ id, companionId: CAPPED }
			);
			expect(res.status).toBe(400);
			expect(res.data?.error).toContain(String(MAX_DOCUMENTS_PER_COMPANION));
			expect(await docsOf(CAPPED)).toHaveLength(MAX_DOCUMENTS_PER_COMPANION);
			// Only the starting stock's purchase is there.
			expect(await purchases(id)).toHaveLength(1);
			expect(await supplyRow(id)).toEqual(before);
			expect(store.puts).toHaveLength(1);
			expect(store.deletes).toEqual(store.puts);
		});
		it('refuses a long product reference before storing the receipt', async () => {
			const id = await createSupply(input({ name: 'Long ref' }), [EIN], USER);
			const res = await call(
				detailActions.purchase,
				{
					date: localDateISO(),
					quantity: '5',
					productRef: 'x'.repeat(201),
					receipt: await png()
				},
				{ id }
			);
			expect(res.status).toBe(400);
			expect(res.data?.error).toBe('Keep the product reference to 200 characters or fewer.');
			expect(store.puts).toEqual([]);
			expect(await purchases(id)).toHaveLength(1);
		});

		describe('create with a first purchase', () => {
			const named = (name: string) =>
				db.query.supplies.findMany({ where: eq(schema.supplies.name, name) });

			it('saves the cost and receipt on the starting stock, on its bought-on date', async () => {
				const res = await call(newActions.create, {
					...counted,
					name: 'sa-first',
					firstPurchaseDate: '2026-11-01',
					cost: '24.99',
					receipt: await png(),
					companionIds: [EIN]
				});
				expect(res.status).toBe(303);
				const id = res.location!.split('/').pop()!;
				const [doc] = (await docsOf(EIN)).filter((d) => d.title === 'Receipt: sa-first');
				expect(doc).toMatchObject({ category: 'receipt', documentDate: '2026-11-01' });
				const [bought] = await purchases(id);
				expect(bought).toMatchObject({
					quantityDelta: 6,
					costMinor: 2499,
					currency: 'USD',
					documentId: doc.id,
					companionId: EIN
				});
				expect(localDateISO(bought.at)).toBe('2026-11-01');
			});

			it('files the receipt under the pet the supply opens on', async () => {
				const res = await call(newActions.create, {
					...counted,
					name: 'sa-elsewhere',
					receipt: await png(),
					companionIds: [ED]
				});
				expect(res.location).toMatch(new RegExp(`^/${ED}/supplies/`));
				expect((await docsOf(ED)).some((d) => d.title === 'Receipt: sa-elsewhere')).toBe(true);
			});

			it('at the document cap saves nothing and removes the stored receipt', async () => {
				const res = await call(
					newActions.create,
					{ ...counted, name: 'sa-capped', receipt: await png(), companionIds: [CAPPED] },
					{ companionId: CAPPED }
				);
				expect(res.status).toBe(400);
				expect(res.data?.values).toMatchObject({ name: 'sa-capped' });
				expect(await named('sa-capped')).toHaveLength(0);
				expect(store.puts).toHaveLength(1);
				expect(store.deletes).toEqual(store.puts);
			});

			it('a failed save removes the stored receipt and keeps what was typed', async () => {
				db.run(
					sql.raw(
						"CREATE TEMP TRIGGER sa_boom BEFORE INSERT ON supplies WHEN NEW.name = 'sa-boom' BEGIN SELECT RAISE(ABORT, 'boom'); END"
					)
				);
				try {
					const res = await call(newActions.create, {
						...counted,
						name: 'sa-boom',
						cost: '3',
						receipt: await png(),
						companionIds: [EIN]
					});
					expect(res).toMatchObject({
						status: 400,
						data: { error: "The supply couldn't be saved. Try again.", values: { cost: '3' } }
					});
				} finally {
					db.run(sql.raw('DROP TRIGGER sa_boom'));
				}
				expect(await named('sa-boom')).toHaveLength(0);
				expect((await docsOf(EIN)).some((d) => d.title === 'Receipt: sa-boom')).toBe(false);
				expect(store.puts).toHaveLength(1);
				expect(store.deletes).toEqual(store.puts);
			});

			it('refuses a cost or receipt with no starting stock, before storing anything', async () => {
				const none = await call(newActions.create, {
					...counted,
					name: 'sa-nostock',
					startingQuantity: '',
					cost: '5',
					companionIds: [EIN]
				});
				expect(none.data?.error).toBe(
					'Enter a starting count above 0 to save the purchase details.'
				);
				const undated = await call(newActions.create, {
					name: 'sa-nostock',
					kind: 'duration',
					lastsDays: '30',
					receipt: await png(),
					companionIds: [EIN]
				});
				expect(undated.data?.error).toBe(
					'Enter when you last bought one to save the purchase details.'
				);
				const badCost = await call(newActions.create, {
					...counted,
					name: 'sa-nostock',
					cost: 'abc',
					companionIds: [EIN]
				});
				expect(badCost.status).toBe(400);
				expect(await named('sa-nostock')).toHaveLength(0);
				expect(store.puts).toEqual([]);
			});

			it('refuses a long product reference before storing the receipt, and echoes it', async () => {
				const productRef = 'x'.repeat(201);
				const res = await call(newActions.create, {
					...counted,
					name: 'sa-longref',
					merchant: 'Ganymede',
					productRef,
					receipt: await png(),
					companionIds: [EIN]
				});
				expect(res.status).toBe(400);
				expect(res.data?.error).toBe(t('en', 'error.productRefTooLong', { max: 200 }));
				expect(res.data?.values).toMatchObject({
					name: 'sa-longref',
					merchant: 'Ganymede',
					productRef
				});
				expect(await named('sa-longref')).toHaveLength(0);
				expect(store.puts).toEqual([]);
			});

			it('refuses a store or reference alone with no starting stock, and echoes it', async () => {
				const typed: Record<string, string>[] = [{ merchant: 'Ganymede' }, { productRef: 'GPS-1' }];
				for (const fields of typed) {
					const none = await call(newActions.create, {
						...counted,
						name: 'sa-nodetails',
						startingQuantity: '',
						...fields,
						companionIds: [EIN]
					});
					expect(none.status).toBe(400);
					expect(none.data?.error).toBe(
						'Enter a starting count above 0 to save the purchase details.'
					);
					expect(none.data?.values).toMatchObject(fields);
					const undated = await call(newActions.create, {
						name: 'sa-nodetails',
						kind: 'duration',
						lastsDays: '30',
						...fields,
						companionIds: [EIN]
					});
					expect(undated.status).toBe(400);
					expect(undated.data?.error).toBe(
						'Enter when you last bought one to save the purchase details.'
					);
					expect(undated.data?.values).toMatchObject(fields);
				}
				expect(await named('sa-nodetails')).toHaveLength(0);
			});
		});
	});

	describe('editPurchase', () => {
		const TODAY = localDateISO();
		const purchasePets = async (eventId: string) =>
			(
				await db.query.supplyPurchaseCompanions.findMany({
					where: eq(schema.supplyPurchaseCompanions.eventId, eventId)
				})
			)
				.map((r) => r.companionId)
				.sort();
		const eventRow = async (id: string) =>
			(await db.query.supplyEvents.findFirst({ where: eq(schema.supplyEvents.id, id) }))!;
		/** The purchase, its supply and its pets, to compare before and after. */
		const snapshot = async (supplyId: string, eventId: string) => ({
			supply: await supplyRow(supplyId),
			event: await eventRow(eventId),
			pets: await purchasePets(eventId)
		});
		/** A supply and the one purchase it starts with, changed to `event`. */
		async function bought(
			event: Partial<typeof schema.supplyEvents.$inferInsert> = {},
			p: Partial<SupplyInput> = {},
			pets = [EIN]
		) {
			const id = await createSupply(input(p), pets, USER);
			const [{ id: eventId }] = await purchases(id);
			if (Object.keys(event).length > 0)
				await db.update(schema.supplyEvents).set(event).where(eq(schema.supplyEvents.id, eventId));
			return { id, eventId };
		}
		async function withReceipt(name: string) {
			const { id, eventId } = await bought({}, { name });
			const res = await call(
				detailActions.editPurchase,
				{ eventId, merchant: 'Ganymede', receipt: await png() },
				{ id }
			);
			expect(res).toEqual({ purchaseEdited: true });
			store.puts.length = 0;
			return { id, eventId };
		}

		it('changes the details of a counted purchase and nothing else', async () => {
			const { id, eventId } = await bought(
				{ costMinor: 1000, currency: 'USD', note: 'old', merchant: 'Old', productRef: 'OLD-1' },
				{ firstPurchaseDate: addDaysYmd(TODAY, -5), expiresOn: '2027-06-01' }
			);
			await db.insert(schema.medications).values({
				id: 'sa-med',
				companionId: EIN,
				name: 'Carprofen',
				startedOn: '2026-01-01',
				supplyId: id
			});
			const dose = { id: 'sa-dose', medicationId: 'sa-med', givenAt: new Date(), givenBy: USER };
			await db.insert(schema.medicationDoses).values({ ...dose, source: 'manual' });
			db.transaction((tx) => applyDoseStock(tx, dose));
			const before = await snapshot(id, eventId);
			expect(before.supply?.quantity).toBe(9);
			expect(before.pets).toEqual([EIN]);

			const res = await call(
				detailActions.editPurchase,
				{
					eventId,
					merchant: ' Ganymede ',
					productRef: 'GPS-1',
					cost: '24.00',
					currency: 'USD',
					note: ' vet '
				},
				{ id }
			);
			expect(res).toEqual({ purchaseEdited: true });
			expect(await snapshot(id, eventId)).toEqual({
				...before,
				event: {
					...before.event,
					merchant: 'Ganymede',
					productRef: 'GPS-1',
					costMinor: 2400,
					note: 'vet'
				}
			});
			expect(await purchases(id)).toHaveLength(2);
		});

		it('changes the details of a duration purchase with a later one, and nothing else', async () => {
			const { id, eventId } = await bought(
				{},
				{
					name: 'Kibble',
					kind: 'duration',
					unit: null,
					startingQuantity: null,
					lastsDays: 30,
					firstPurchaseDate: addDaysYmd(TODAY, -10)
				}
			);
			await call(
				detailActions.purchase,
				{ date: TODAY, units: '2', addsToStock: 'on', expiresOn: '2027-06-01' },
				{ id }
			);
			const before = await snapshot(id, eventId);
			expect(before.supply?.stockedUnits).toBe(3);

			await call(
				detailActions.editPurchase,
				{ eventId, merchant: 'Ganymede', productRef: 'GPS-1', cost: '5', currency: 'USD' },
				{ id }
			);
			expect(await snapshot(id, eventId)).toEqual({
				...before,
				event: {
					...before.event,
					merchant: 'Ganymede',
					productRef: 'GPS-1',
					costMinor: 500,
					currency: 'USD'
				}
			});
		});

		it('leaves out a pet linked to the supply after the purchase', async () => {
			const { id, eventId } = await bought();
			await updateSupply(id, input(), [EIN, ED]);
			await call(detailActions.editPurchase, { eventId, cost: '5', currency: 'USD' }, { id });
			expect((await linksOf(id)).sort()).toEqual([ED, EIN]);
			expect(await purchasePets(eventId)).toEqual([EIN]);
		});

		it('blank fields are stored as null, a cleared cost with its currency', async () => {
			const { id, eventId } = await bought({
				costMinor: 1000,
				currency: 'EUR',
				note: 'old',
				merchant: 'Old',
				productRef: 'OLD-1'
			});
			await call(detailActions.editPurchase, { eventId, merchant: ' ', cost: '' }, { id });
			expect(await eventRow(eventId)).toMatchObject({
				costMinor: null,
				currency: null,
				note: null,
				merchant: null,
				productRef: null
			});
		});

		it('a cost keeps the purchase’s own currency; a first one takes the household’s', async () => {
			const euro = await bought({ costMinor: 1000, currency: 'EUR' });
			await call(
				detailActions.editPurchase,
				{ eventId: euro.eventId, cost: '12,50', currency: 'EUR' },
				{ id: euro.id }
			);
			expect(await eventRow(euro.eventId)).toMatchObject({ costMinor: 1250, currency: 'EUR' });

			const yen = await bought({ costMinor: 1200, currency: 'JPY' });
			await call(
				detailActions.editPurchase,
				{ eventId: yen.eventId, cost: '1200', currency: 'JPY' },
				{ id: yen.id }
			);
			expect(await eventRow(yen.eventId)).toMatchObject({ costMinor: 1200, currency: 'JPY' });

			const none = await bought();
			try {
				await setCurrency('CZK', USER);
				await call(
					detailActions.editPurchase,
					{ eventId: none.eventId, cost: '24', currency: 'CZK' },
					{ id: none.id }
				);
			} finally {
				await setCurrency('USD', USER);
			}
			expect(await eventRow(none.eventId)).toMatchObject({ costMinor: 2400, currency: 'CZK' });
		});

		it('refuses a cost typed in another currency than it would be stored in', async () => {
			const euro = await bought({ costMinor: 1000, currency: 'EUR' });
			const none = await bought();
			const cases = [
				{ ...euro, cost: '12.50', currency: 'USD' },
				{ ...none, cost: '12.50', currency: 'EUR' },
				// Not a valid yen amount, but it was typed as dollars.
				{ ...(await bought({ costMinor: 1200, currency: 'JPY' })), cost: '12.50', currency: 'USD' }
			];
			for (const { id, eventId, cost, currency } of cases) {
				const before = await snapshot(id, eventId);
				const res = await call(
					detailActions.editPurchase,
					{ eventId, merchant: 'Ganymede', cost, currency, receipt: await png() },
					{ id }
				);
				expect(res).toMatchObject({
					status: 400,
					data: {
						error:
							'The household currency changed while this form was open. Check the amounts and save again.'
					}
				});
				expect(await snapshot(id, eventId)).toEqual(before);
			}
			expect(store.puts).toEqual([]);

			// Without a cost the currency doesn't matter.
			const res = await call(
				detailActions.editPurchase,
				{ eventId: none.eventId, merchant: 'Ganymede', cost: ' ', currency: 'EUR' },
				{ id: none.id }
			);
			expect(res).toEqual({ purchaseEdited: true });
			expect(await eventRow(none.eventId)).toMatchObject({
				merchant: 'Ganymede',
				costMinor: null,
				currency: null
			});
		});

		it('refuses a bad cost and values that are too long, before storing the receipt', async () => {
			const { id, eventId } = await bought();
			const before = await snapshot(id, eventId);
			const cases: [Record<string, string>, string][] = [
				[{ cost: '1.234', currency: 'USD' }, 'Enter a valid cost.'],
				[{ merchant: 'x'.repeat(201) }, 'Keep the store name to 200 characters or fewer.'],
				[{ productRef: 'x'.repeat(201) }, 'Keep the product reference to 200 characters or fewer.'],
				[
					{ note: 'x'.repeat(MAX_NOTE_LEN + 1) },
					t('en', 'error.noteTooLong', { max: MAX_NOTE_LEN })
				]
			];
			for (const [fields, error] of cases) {
				const res = await call(
					detailActions.editPurchase,
					{ eventId, ...fields, receipt: await png() },
					{ id }
				);
				expect(res).toMatchObject({ status: 400, data: { error } });
			}
			expect(await snapshot(id, eventId)).toEqual(before);
			expect(store.puts).toEqual([]);
		});

		it('adds a receipt with the purchase’s date, under the chosen pet', async () => {
			const { id, eventId } = await bought(
				{},
				{ name: 'sa-late', firstPurchaseDate: '2026-11-01' },
				[EIN, ED]
			);
			const before = await snapshot(id, eventId);
			const res = await call(
				detailActions.editPurchase,
				{ eventId, receipt: await png(), receiptCompanionId: ED },
				{ id }
			);
			expect(res).toEqual({ purchaseEdited: true });
			const [doc] = (await docsOf(ED)).filter((d) => d.title === 'Receipt: sa-late');
			expect(doc).toMatchObject({
				category: 'receipt',
				documentDate: '2026-11-01',
				originalName: 'receipt.png',
				uploadedBy: USER
			});
			expect(store.puts).toEqual([doc.storageKey]);
			expect(store.deletes).toEqual([]);
			expect(await snapshot(id, eventId)).toEqual({
				...before,
				event: { ...before.event, documentId: doc.id, companionId: ED }
			});
		});

		it('files a receipt only under an active pet using the supply', async () => {
			const { id, eventId } = await bought({}, {}, [EIN, GONE]);
			const before = await snapshot(id, eventId);
			for (const receiptCompanionId of [OTHER, GONE]) {
				const res = await call(
					detailActions.editPurchase,
					{ eventId, merchant: 'Ganymede', receipt: await png(), receiptCompanionId },
					{ id }
				);
				expect(res.status).toBe(400);
			}
			expect(await snapshot(id, eventId)).toEqual(before);
			expect(store.puts).toEqual([]);

			// Without a receipt the pet isn't looked at.
			const res = await call(
				detailActions.editPurchase,
				{ eventId, merchant: 'Ganymede', receiptCompanionId: GONE },
				{ id }
			);
			expect(res).toEqual({ purchaseEdited: true });
		});

		const HAS_RECEIPT = {
			status: 409,
			data: {
				error:
					'This purchase has a receipt by now. Your other changes are still here, so save again to keep them.'
			}
		};

		it('refuses a second receipt, and saves the same changes without one', async () => {
			const { id, eventId } = await withReceipt('sa-twice');
			const before = await snapshot(id, eventId);
			const docs = await docsOf(EIN);
			const receipts: Fields[] = [{ receipt: await png() }, { paperlessId: '7' }];
			for (const receipt of receipts) {
				const res = await call(
					detailActions.editPurchase,
					{ eventId, merchant: 'Io Market', ...receipt },
					{ id }
				);
				expect(res).toMatchObject(HAS_RECEIPT);
			}
			expect(await snapshot(id, eventId)).toEqual(before);
			expect(await docsOf(EIN)).toEqual(docs);
			expect(store.puts).toEqual([]);

			const res = await call(
				detailActions.editPurchase,
				{ eventId, merchant: 'Io Market' },
				{ id }
			);
			expect(res).toEqual({ purchaseEdited: true });
			// The receipt and the pet it is filed under stay.
			expect(await snapshot(id, eventId)).toEqual({
				...before,
				event: { ...before.event, merchant: 'Io Market' }
			});
		});

		it('takes a new receipt after the old document was deleted', async () => {
			const { id, eventId } = await withReceipt('sa-again');
			const { documentId } = await eventRow(eventId);
			await db.delete(schema.documents).where(eq(schema.documents.id, documentId!));
			const res = await call(detailActions.editPurchase, { eventId, receipt: await png() }, { id });
			expect(res).toEqual({ purchaseEdited: true });
			const [doc] = (await docsOf(EIN)).filter((d) => d.title === 'Receipt: sa-again');
			expect((await eventRow(eventId)).documentId).toBe(doc.id);
		});

		it('refuses when the purchase gets a receipt while the file is being stored', async () => {
			const other = await withReceipt('sa-other-receipt');
			const { documentId } = await eventRow(other.eventId);
			const { id, eventId } = await bought({}, { name: 'sa-raced' });
			const docs = await docsOf(EIN);
			store.duringPut = async () =>
				db
					.update(schema.supplyEvents)
					.set({ documentId })
					.where(eq(schema.supplyEvents.id, eventId));
			const res = await call(
				detailActions.editPurchase,
				{ eventId, merchant: 'Ganymede', receipt: await png() },
				{ id }
			);
			expect(res).toMatchObject(HAS_RECEIPT);
			expect(await eventRow(eventId)).toMatchObject({ documentId, merchant: null });
			expect(await docsOf(EIN)).toEqual(docs);
			expect(store.puts).toHaveLength(1);
			expect(store.deletes).toEqual(store.puts);
		});

		it('refuses when the purchase is deleted while the file is being stored', async () => {
			const { id, eventId } = await bought({}, { name: 'sa-vanished' });
			store.duringPut = () => call(detailActions.deleteEvent, { eventId }, { id });
			const res = await call(detailActions.editPurchase, { eventId, receipt: await png() }, { id });
			expect(res).toMatchObject({ status: 404, data: { error: 'History entry not found.' } });
			expect((await docsOf(EIN)).some((d) => d.title === 'Receipt: sa-vanished')).toBe(false);
			expect(store.puts).toHaveLength(1);
			expect(store.deletes).toEqual(store.puts);
		});

		it('at the document cap changes nothing and removes the stored receipt', async () => {
			const { id, eventId } = await bought({}, {}, [CAPPED]);
			const before = await snapshot(id, eventId);
			const res = await call(
				detailActions.editPurchase,
				{ eventId, merchant: 'Ganymede', receipt: await png() },
				{ id, companionId: CAPPED }
			);
			expect(res.status).toBe(400);
			expect(res.data?.error).toContain(String(MAX_DOCUMENTS_PER_COMPANION));
			expect(await snapshot(id, eventId)).toEqual(before);
			expect(await docsOf(CAPPED)).toHaveLength(MAX_DOCUMENTS_PER_COMPANION);
			expect(store.puts).toHaveLength(1);
			expect(store.deletes).toEqual(store.puts);
		});

		it('finds only a purchase of this supply', async () => {
			const { id } = await bought();
			const other = await bought();
			await call(detailActions.correct, { actual: '7' }, { id });
			await db.insert(schema.supplyEvents).values({
				id: 'sa-use',
				supplyId: id,
				type: 'use',
				at: new Date(),
				quantityDelta: -1
			});
			const correction = (await purchases(id)).find((e) => e.type === 'correction')!;
			for (const eventId of ['sa-use', correction.id, other.eventId, 'nope', '']) {
				const res = await call(detailActions.editPurchase, { eventId, merchant: 'X' }, { id });
				expect(res).toMatchObject({ status: 404, data: { error: 'History entry not found.' } });
			}
			for (const event of [...(await purchases(id)), await eventRow(other.eventId)])
				expect(event.merchant).toBeNull();
		});
	});

	it('purchase refuses a receipt pet the supply is not linked to', async () => {
		const id = await createSupply(input(), [EIN], USER);
		const res = await call(
			detailActions.purchase,
			{ date: localDateISO(), quantity: '5', receiptCompanionId: OTHER },
			{ id }
		);
		expect(res.status).toBe(400);
		expect((await supplyRow(id))?.quantity).toBe(10);
	});

	it('purchase refuses a future date, a quantity of 0 and a bad cost', async () => {
		const id = await createSupply(input(), [EIN], USER);
		const tomorrow = new Date();
		tomorrow.setDate(tomorrow.getDate() + 1);
		const cases: Record<string, string>[] = [
			{ date: localDateISO(tomorrow), quantity: '5' },
			{ date: localDateISO(), quantity: '0' },
			{ date: localDateISO(), quantity: '5', cost: '-1', currency: 'USD' },
			{ date: localDateISO(), quantity: '5', cost: '1.234', currency: 'USD' },
			{ date: localDateISO(), quantity: '100001' },
			{ date: localDateISO(), quantity: '1e2' }
		];
		for (const fields of cases) {
			expect((await call(detailActions.purchase, fields, { id })).status).toBe(400);
		}
		expect((await supplyRow(id))?.quantity).toBe(10);
	});

	it('every detail action refuses caretakers, archived pets and another pet’s supply', async () => {
		const mine = await createSupply(input(), [EIN], USER);
		const theirs = await createSupply(input(), [OTHER], USER);
		const archived = await createSupply(input(), [GONE], USER);
		const fields = { date: localDateISO(), quantity: '1', actual: '3', eventId: 'x' };
		for (const name of ['purchase', 'editPurchase', 'correct', 'deleteEvent', 'delete'] as const) {
			const action = detailActions[name];
			expect((await call(action, fields, { id: mine, role: 'caretaker' })).status).toBe(403);
			expect((await call(action, fields, { id: theirs })).status).toBe(404);
			expect((await call(action, fields, { id: archived, companionId: GONE })).status).toBe(403);
		}
		expect((await call(editActions.update, counted, { id: theirs })).status).toBe(404);
		expect((await call(newActions.create, counted, { role: 'caretaker' })).status).toBe(403);
		expect((await call(newActions.create, counted, { companionId: GONE })).status).toBe(403);
		for (const id of [mine, theirs, archived]) expect((await supplyRow(id))?.quantity).toBe(10);
	});

	it('correct sets the count, and the same count changes nothing', async () => {
		const id = await createSupply(input(), [EIN], USER);
		expect((await call(detailActions.correct, { actual: '7' }, { id })).status).toBeUndefined();
		const after = await supplyRow(id);
		expect(after?.quantity).toBe(7);
		expect((await call(detailActions.correct, { actual: '7' }, { id })).status).toBeUndefined();
		expect((await supplyRow(id))?.stockVersion).toBe(after?.stockVersion);
		expect((await call(detailActions.correct, { actual: '-1' }, { id })).status).toBe(400);
		expect((await call(detailActions.correct, { actual: 'abc' }, { id })).status).toBe(400);
		const over = await call(detailActions.correct, { actual: '100001' }, { id });
		expect(over).toMatchObject({ status: 400, data: { error: 'Enter a number up to 100000.' } });
		expect((await supplyRow(id))?.quantity).toBe(7);
	});

	it('deleteEvent reverses a purchase; delete removes the supply', async () => {
		const id = await createSupply(input(), [EIN], USER);
		const [start] = await purchases(id);
		expect((await call(detailActions.deleteEvent, { eventId: start.id }, { id })).status).toBe(
			undefined
		);
		expect((await supplyRow(id))?.quantity).toBe(0);
		expect((await call(detailActions.deleteEvent, { eventId: start.id }, { id })).status).toBe(404);
		const res = await call(detailActions.delete, {}, { id });
		expect(res).toMatchObject({ status: 303, location: `/${EIN}/supplies` });
		expect(await supplyRow(id)).toBeUndefined();
	});

	it('delete writes the reference line of a kept cost in the user’s language', async () => {
		const id = await createSupply(input({ startingQuantity: null }), [EIN], USER);
		await call(
			detailActions.purchase,
			{ date: localDateISO(), quantity: '5', cost: '3', currency: 'USD', productRef: 'DE-REF-1' },
			{ id }
		);
		const res = await call(detailActions.delete, {}, { id, locale: 'de' });
		expect(res.status).toBe(303);
		const line = t('de', 'page.supplies.productRefNote', { ref: 'DE-REF-1' });
		expect(line).not.toBe(t('en', 'page.supplies.productRefNote', { ref: 'DE-REF-1' }));
		const kept = await db.query.expenses.findMany({ where: eq(schema.expenses.note, line) });
		expect(kept).toHaveLength(1);
	});

	it('create links the chosen pets and refuses unknown or archived ones', async () => {
		const res = await call(newActions.create, { ...counted, companionIds: [EIN, ED] });
		expect(res.status).toBe(303);
		const id = res.location!.split('/').pop()!;
		expect(res.location).toBe(`/${EIN}/supplies/${id}`);
		expect((await linksOf(id)).sort()).toEqual([ED, EIN].sort());
		expect((await supplyRow(id))?.quantity).toBe(6);

		for (const companionIds of [[EIN, 'nope'], [EIN, GONE], []]) {
			const bad = await call(newActions.create, { ...counted, name: 'sa-bad', companionIds });
			expect(bad.status).toBe(400);
			expect(bad.data?.values).toMatchObject({ name: 'sa-bad' });
		}
		const made = await db.query.supplies.findMany({ where: eq(schema.supplies.name, 'sa-bad') });
		expect(made).toHaveLength(0);
	});

	it('update keeps an archived pet that was already linked, and moves to a linked pet', async () => {
		const id = await createSupply(input(), [EIN, GONE], USER);
		const fields = { ...counted, name: 'Renamed', companionIds: [EIN, GONE] };
		expect((await call(editActions.update, fields, { id })).location).toBe(
			`/${EIN}/supplies/${id}`
		);
		expect((await linksOf(id)).sort()).toEqual([EIN, GONE].sort());
		expect((await supplyRow(id))?.name).toBe('Renamed');

		// Unchecking the route's own pet saves and lands under the remaining one.
		const moved = await call(editActions.update, { ...fields, companionIds: [ED] }, { id });
		expect(moved).toMatchObject({ status: 303, location: `/${ED}/supplies/${id}` });

		// An archived pet that isn't linked can't be added, and one pet must be active.
		const other = await createSupply(input(), [EIN], USER);
		for (const companionIds of [[EIN, GONE], [GONE]]) {
			const res = await call(editActions.update, { ...counted, companionIds }, { id: other });
			expect(res.status).toBe(400);
		}
		expect(await linksOf(other)).toEqual([EIN]);
	});

	it('update keeps the kind and refuses a different one', async () => {
		const id = await createSupply(input(), [EIN], USER);
		const res = await call(
			editActions.update,
			{ ...counted, kind: 'duration', lastsDays: '30', companionIds: [EIN] },
			{ id }
		);
		expect(res.status).toBe(400);
		expect((await supplyRow(id))?.kind).toBe('counted');
	});
});
