import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import sharp from 'sharp';
import { db, schema } from '#lib/server/db/index.js';
import { setCurrency } from '#lib/server/app-settings.js';
import { insertExpense, type ExpenseInput, type ExpenseLinks } from '#lib/server/expenses.js';
import { addDaysYmd, localDateISO } from '#lib/date.js';
import type { ExpenseFormValues } from '#lib/spending.js';
import * as newPage from '../../routes/(app)/(companion)/[companionId]/spending/new/+page.server';
import * as detailPage from '../../routes/(app)/(companion)/[companionId]/spending/[id]/+page.server';
import * as editPage from '../../routes/(app)/(companion)/[companionId]/spending/[id]/edit/+page.server';

// Receipts go to an in-memory store, so a test can see what was put and removed.
const store = vi.hoisted(() => ({ puts: [] as string[], deletes: [] as string[] }));
vi.mock('#lib/server/storage/index.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('#lib/server/storage/index.js')>();
	const backend = {
		provider: 'local',
		put: async ({ key }: { key: string }) => {
			store.puts.push(key);
			return { key };
		},
		get: async () => null,
		delete: async (key: string) => {
			store.deletes.push(key);
		}
	};
	return { ...actual, getStorage: () => backend, STORAGE_BACKEND: 'local' };
});

const EIN = 'ea-ein';
const ED = 'ea-ed';
const OTHER = 'ea-other';
const GONE = 'ea-gone';
const USER = 'ea-user';
const TODAY = localDateISO();
const NO_LINKS: ExpenseLinks = { documentId: null, healthEventId: null };

const create = newPage.actions.create;
const update = editPage.actions.update;
const remove = detailPage.actions.delete;

type Fields = Record<string, string | string[] | File>;
type Failed = { error?: string; values?: ExpenseFormValues; currency?: string };
type Result = { status?: number; location?: string; data?: Failed };
type Opts = { role?: string; id?: string; companionId?: string; query?: string };

function form(fields: Fields) {
	const fd = new FormData();
	for (const [k, v] of Object.entries(fields)) {
		for (const item of Array.isArray(v) ? v : [v]) fd.append(k, item);
	}
	return fd;
}

/** Runs an action or load; a redirect or error comes back as its fields instead of throwing. */
async function run(fn: unknown, event: object): Promise<unknown> {
	try {
		return (await (fn as (e: never) => Promise<unknown>)(event as never)) ?? {};
	} catch (e) {
		if (typeof (e as Result)?.status === 'number') return e;
		throw e;
	}
}

const eventFor = (opts: Opts) => ({
	params: { companionId: opts.companionId ?? EIN, id: opts.id ?? '' },
	locals: { user: { id: USER, role: opts.role ?? 'member' }, locale: 'en' }
});

const call = (action: unknown, fields: Fields, opts: Opts = {}) =>
	run(action, {
		...eventFor(opts),
		request: { formData: async () => form(fields) }
	}) as Promise<Result>;

async function open<T>(load: (e: never) => T, opts: Opts = {}) {
	const companionId = opts.companionId ?? EIN;
	return (await run(load, {
		...eventFor(opts),
		parent: async () => ({
			companion: await db.query.companions.findFirst({
				where: eq(schema.companions.id, companionId)
			})
		}),
		url: new URL(`http://localhost/${companionId}/spending${opts.query ?? ''}`)
	})) as Exclude<Awaited<T>, void> & Result;
}

const posted = (fields: Fields = {}): Fields => ({
	currency: 'USD',
	amount: '14.00',
	category: 'toys',
	date: TODAY,
	title: '',
	merchant: '',
	note: '',
	documentId: '',
	healthEventId: '',
	companionIds: EIN,
	...fields
});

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

const insert = (
	p: Partial<ExpenseInput> = {},
	links: Partial<ExpenseLinks> = {},
	currency = 'USD'
): string =>
	db.transaction((tx) =>
		insertExpense(
			tx,
			{
				title: null,
				merchant: null,
				spentOn: TODAY,
				lines: [{ category: 'food', amountMinor: 1000 }],
				companionIds: [EIN],
				note: null,
				...p
			},
			{ ...NO_LINKS, ...links, currency, createdBy: USER }
		)
	);

let count = 0;
async function addDocument(companionId: string): Promise<string> {
	const id = `ea-doc-${++count}`;
	await db.insert(schema.documents).values({
		id,
		companionId,
		filename: `${id}.pdf`,
		provider: 'local',
		storageKey: `documents/${companionId}/${id}.pdf`,
		title: `Invoice ${count}`,
		category: 'receipt',
		mimeType: 'application/pdf',
		uploadedBy: USER
	});
	return id;
}
async function addEvent(companionId: string): Promise<string> {
	const id = `ea-event-${++count}`;
	await db.insert(schema.healthEvents).values({
		id,
		companionId,
		type: 'vet_visit',
		title: `Visit ${count}`,
		occurredAt: new Date(),
		loggedBy: USER
	});
	return id;
}

const stored = (id: string) =>
	db.query.expenses.findFirst({
		where: eq(schema.expenses.id, id),
		with: { lines: true, companions: true }
	});
const petsOf = async (id: string) =>
	(await stored(id))!.companions.map((c) => c.companionId).sort();
const total = () => db.$count(schema.expenses);
const docsOf = (companionId: string) =>
	db.query.documents.findMany({ where: eq(schema.documents.companionId, companionId) });
const idFrom = (res: Result) => res.location!.split('/').pop()!;

beforeAll(async () => {
	await db.insert(schema.users).values({
		id: USER,
		username: USER,
		displayName: 'EA',
		role: 'member'
	} as typeof schema.users.$inferInsert);
	await db.insert(schema.companions).values([
		{ id: EIN, name: 'Ein' },
		{ id: ED, name: 'Edward' },
		{ id: OTHER, name: 'Other' },
		{ id: GONE, name: 'Gone', isActive: false }
	] as (typeof schema.companions.$inferInsert)[]);
});
beforeEach(() => {
	store.puts.length = 0;
	store.deletes.length = 0;
});
afterEach(async () => {
	vi.restoreAllMocks();
	await setCurrency('USD', USER);
});

describe('create an expense', () => {
	it('stores the app currency and opens the expense', async () => {
		await setCurrency('EUR', USER);
		const res = await call(create, posted({ currency: 'EUR' }));
		expect(res.status).toBe(303);
		expect(res.location).toMatch(new RegExp(`^/${EIN}/spending/[^/]+$`));
		expect(await stored(idFrom(res))).toMatchObject({
			currency: 'EUR',
			title: null,
			spentOn: TODAY,
			createdBy: USER,
			lines: [{ category: 'toys', amountMinor: 1400 }],
			companions: [{ companionId: EIN }]
		});
	});

	it('refuses a caretaker, an unknown pet, an archived pet page and no active pet', async () => {
		const before = await total();
		expect((await call(create, posted(), { role: 'caretaker' })).status).toBe(403);
		expect((await call(create, posted(), { companionId: 'nope' })).status).toBe(404);
		expect((await call(create, posted(), { companionId: GONE })).status).toBe(403);
		const unknown = await call(create, posted({ companionIds: [EIN, 'nope'] }));
		expect(unknown.data?.error).toBe('Companion not found');
		// A new expense can't choose an archived pet, even next to an active one.
		expect((await call(create, posted({ companionIds: [EIN, GONE] }))).status).toBe(400);
		const none = await call(create, posted({ companionIds: [] }));
		expect(none.data?.error).toBe("Choose at least one pet that isn't archived.");
		expect(await total()).toBe(before);
	});

	it('refuses amounts typed in another currency and names the current one', async () => {
		const before = await total();
		const res = await call(create, posted({ currency: 'EUR', receipt: await png() }));
		expect(res).toMatchObject({
			status: 400,
			data: {
				error:
					'The household currency changed while this form was open. Check the amounts and save again.',
				currency: 'USD',
				values: { lines: [{ amount: '14.00', category: 'toys' }] }
			}
		});
		expect(await total()).toBe(before);
		expect(store.puts).toEqual([]);
	});

	it('echoes what was typed when the form is refused', async () => {
		const res = await call(
			create,
			posted({
				amount: ['1,234', '5'],
				category: ['food', ''],
				title: 'Order',
				merchant: 'Shop',
				note: 'Two boxes',
				companionIds: [EIN, ED]
			})
		);
		expect(res.data).toEqual({
			error: 'Enter a valid cost.',
			currency: 'USD',
			values: {
				lines: [
					{ amount: '1,234', category: 'food' },
					{ amount: '5', category: '' }
				],
				date: TODAY,
				title: 'Order',
				merchant: 'Shop',
				note: 'Two boxes',
				companionIds: [EIN, ED],
				documentId: '',
				healthEventId: ''
			}
		});
	});

	it('files a receipt under the title, or the first category', async () => {
		const date = addDaysYmd(TODAY, -3);
		const titled = await call(create, posted({ title: 'Rope', date, receipt: await png() }));
		const plain = await call(create, posted({ receipt: await png() }));
		const docs = await docsOf(EIN);
		const rope = docs.find((d) => d.title === 'Receipt: Rope');
		expect(rope).toMatchObject({ category: 'receipt', documentDate: date, uploadedBy: USER });
		expect((await stored(idFrom(titled)))?.documentId).toBe(rope!.id);
		const toys = docs.find((d) => d.title === 'Receipt: Toys');
		expect((await stored(idFrom(plain)))?.documentId).toBe(toys!.id);
		expect(store.deletes).toEqual([]);
	});

	it('links a posted document and stores no receipt beside it', async () => {
		const documentId = await addDocument(EIN);
		const healthEventId = await addEvent(EIN);
		const res = await call(create, posted({ documentId, healthEventId, receipt: await png() }));
		expect(await stored(idFrom(res))).toMatchObject({ documentId, healthEventId });
		expect(store.puts).toEqual([]);
	});

	it('refuses a link that no longer exists and removes the stored receipt', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const before = await total();
		const docs = (await docsOf(EIN)).length;
		const error =
			'The linked document or health event no longer exists. Remove the link and save again.';

		const document = await call(create, posted({ documentId: 'deleted' }));
		expect(document).toMatchObject({
			status: 400,
			data: { error, values: { documentId: 'deleted', lines: [{ amount: '14.00' }] } }
		});
		expect(store.puts).toEqual([]);

		const event = await call(create, posted({ healthEventId: 'deleted', receipt: await png() }));
		expect(event).toMatchObject({
			status: 400,
			data: { error, values: { healthEventId: 'deleted' } }
		});
		expect(store.puts).toHaveLength(1);
		expect(store.deletes).toEqual(store.puts);
		expect(await total()).toBe(before);
		expect(await docsOf(EIN)).toHaveLength(docs);
		// A refused link is an answer, not a server error.
		expect(logged).not.toHaveBeenCalled();
	});

	it("unchecking the page's pet opens and files the expense under the other one", async () => {
		const res = await call(
			create,
			posted({ title: 'Moved', companionIds: ED, receipt: await png() })
		);
		expect(res.location).toMatch(new RegExp(`^/${ED}/spending/`));
		expect((await docsOf(ED)).map((d) => d.title)).toContain('Receipt: Moved');

		const refused = await call(
			create,
			posted({ companionIds: ED, documentId: await addDocument(EIN) })
		);
		expect(refused).toMatchObject({
			status: 400,
			data: {
				error:
					"The linked document or health event belongs to a pet that isn't checked. Check that pet, or remove the link first."
			}
		});
	});

	it('a failed save removes the stored receipt and keeps what was typed', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		db.run(
			sql.raw(
				"CREATE TEMP TRIGGER ea_boom BEFORE INSERT ON expenses BEGIN SELECT RAISE(ABORT, 'boom'); END"
			)
		);
		try {
			const res = await call(create, posted({ title: 'Boom', receipt: await png() }));
			expect(res).toMatchObject({
				status: 400,
				data: { error: "Couldn't save the expense. Try again.", values: { title: 'Boom' } }
			});
		} finally {
			db.run(sql.raw('DROP TRIGGER ea_boom'));
		}
		expect(logged).toHaveBeenCalledOnce();
		expect(store.puts).toHaveLength(1);
		expect(store.deletes).toEqual(store.puts);
	});
});

describe('edit an expense', () => {
	it('replaces the fields and keeps the currency it was saved in', async () => {
		const id = insert({ note: 'old' }, {}, 'EUR');
		const refused = await call(update, posted(), { id });
		expect(refused.data).toMatchObject({ currency: 'EUR' });
		expect((await stored(id))?.note).toBe('old');

		const res = await call(update, posted({ currency: 'EUR', title: 'Ball' }), { id });
		expect(res).toMatchObject({ status: 303, location: `/${EIN}/spending/${id}` });
		expect(await stored(id)).toMatchObject({
			title: 'Ball',
			note: null,
			currency: 'EUR',
			lines: [{ category: 'toys', amountMinor: 1400 }]
		});
	});

	it('keeps an archived pet that was already on it, and offers no other', async () => {
		const shared = insert({ companionIds: [EIN, GONE] });
		const data = await open(editPage.load, { id: shared });
		expect(data.companions.map((c: { id: string }) => c.id)).toContain(GONE);
		const fields = posted({ companionIds: [EIN, GONE] });
		expect((await call(update, fields, { id: shared })).status).toBe(303);
		expect(await petsOf(shared)).toEqual([EIN, GONE].sort());

		const alone = insert();
		expect((await call(update, fields, { id: alone })).status).toBe(400);
		expect(await petsOf(alone)).toEqual([EIN]);
	});

	it('a removed link makes room for a new receipt, filed under the first active pet', async () => {
		const documentId = await addDocument(EIN);
		const id = insert({ companionIds: [EIN, ED] }, { documentId });
		const res = await call(
			update,
			posted({ title: 'Swapped', companionIds: ED, receipt: await png() }),
			{ id }
		);
		expect(res.location).toBe(`/${ED}/spending/${id}`);
		const receipt = (await docsOf(ED)).find((d) => d.title === 'Receipt: Swapped');
		expect((await stored(id))?.documentId).toBe(receipt!.id);
		// The old document itself is left alone.
		expect((await docsOf(EIN)).map((d) => d.id)).toContain(documentId);
	});

	it('accepts an unchanged link whose pet was not on the expense before', async () => {
		const documentId = await addDocument(OTHER);
		const id = insert({}, { documentId });
		expect((await call(update, posted({ documentId }), { id })).status).toBe(303);
		expect((await stored(id))?.documentId).toBe(documentId);

		// Another record of that pet is a new link, so the rule applies again.
		const refused = await call(update, posted({ documentId: await addDocument(OTHER) }), { id });
		expect(refused.data?.error).toContain("belongs to a pet that isn't checked");
		const event = await call(update, posted({ documentId, healthEventId: await addEvent(OTHER) }), {
			id
		});
		expect(event.data?.error).toContain("belongs to a pet that isn't checked");
		expect(await stored(id)).toMatchObject({ documentId, healthEventId: null });
	});

	it("refuses to uncheck a linked record's pet, or to keep a deleted record", async () => {
		const documentId = await addDocument(EIN);
		const id = insert({ companionIds: [EIN, ED] }, { documentId });
		const moved = await call(update, posted({ documentId, companionIds: ED }), { id });
		expect(moved.data?.error).toContain("belongs to a pet that isn't checked");
		expect(await petsOf(id)).toEqual([EIN, ED].sort());

		await db.delete(schema.documents).where(eq(schema.documents.id, documentId));
		const gone = await call(update, posted({ documentId }), { id });
		expect(gone.data?.error).toContain('no longer exists');
	});
});

describe('one expense', () => {
	it('is out of reach through a pet that is not on it', async () => {
		const id = insert({ companionIds: [ED] });
		expect((await call(update, posted(), { id })).status).toBe(404);
		expect((await call(remove, {}, { id })).status).toBe(404);
		expect((await open(detailPage.load, { id })).status).toBe(404);
		expect((await open(editPage.load, { id })).status).toBe(404);
		expect(await stored(id)).toBeDefined();
	});

	it('is deleted from its page, leaving the receipt', async () => {
		const documentId = await addDocument(EIN);
		const id = insert({}, { documentId });
		expect((await call(remove, {}, { id, role: 'caretaker' })).status).toBe(403);
		expect(await call(remove, {}, { id })).toMatchObject({
			status: 303,
			location: `/${EIN}/spending`
		});
		expect(await stored(id)).toBeUndefined();
		expect((await docsOf(EIN)).map((d) => d.id)).toContain(documentId);
	});

	it("shows the pet's share beside the full amount", async () => {
		const lines = [
			{ category: 'food' as const, amountMinor: 1001 },
			{ category: 'toys' as const, amountMinor: 1001 }
		];
		const id = insert({ lines, companionIds: [EIN, ED] });
		// Each line is split on its own; the odd cent goes to the first id, "ea-ed".
		expect(await open(detailPage.load, { id })).toMatchObject({
			shareMinor: 1000,
			totalMinor: 2002
		});
		expect(await open(detailPage.load, { id, companionId: ED })).toMatchObject({
			shareMinor: 1002,
			totalMinor: 2002
		});
	});

	it('is readable but not editable on an archived pet', async () => {
		const id = insert({ companionIds: [EIN, GONE] });
		const at = { id, companionId: GONE };
		expect(await open(detailPage.load, at)).toMatchObject({ expense: { id } });
		expect(await open(editPage.load, at)).toMatchObject({
			status: 303,
			location: `/${GONE}/spending/${id}`
		});
		expect((await call(update, posted(), at)).status).toBe(403);
		expect((await call(remove, {}, at)).status).toBe(403);
	});

	it('its pages send a caretaker to /care', async () => {
		const opts = { id: insert(), role: 'caretaker' };
		for (const load of [newPage.load, detailPage.load, editPage.load])
			expect(await open(load as never, opts)).toMatchObject({ status: 302, location: '/care' });
	});
});

describe('the new expense page', () => {
	it('starts blank, today, for this pet, and is closed to an archived one', async () => {
		const data = await open(newPage.load);
		expect(data.currency).toBe('USD');
		expect(data.values).toMatchObject({
			lines: [{ amount: '', category: '' }],
			date: TODAY,
			companionIds: [EIN]
		});
		expect(data.companions.map((c: { id: string }) => c.id)).not.toContain(GONE);
		expect(await open(newPage.load, { companionId: GONE })).toMatchObject({
			status: 303,
			location: `/${GONE}/spending`
		});
	});

	const original = {
		title: 'Daycare',
		merchant: 'Happy Paws',
		note: 'paid cash',
		spentOn: addDaysYmd(TODAY, -40),
		lines: [
			{ category: 'daycare' as const, amountMinor: 6000 },
			{ category: 'treats' as const, amountMinor: 5 }
		],
		companionIds: [EIN, ED, GONE]
	};

	it('copies an expense without its date, note, links or archived pets', async () => {
		const id = insert(original, {
			documentId: await addDocument(EIN),
			healthEventId: await addEvent(EIN)
		});
		const data = await open(newPage.load, { query: `/new?copy=${id}` });
		expect({ ...data.values, companionIds: data.values.companionIds.sort() }).toEqual({
			title: 'Daycare',
			merchant: 'Happy Paws',
			lines: [
				{ amount: '60.00', category: 'daycare' },
				{ amount: '0.05', category: 'treats' }
			],
			date: TODAY,
			note: '',
			documentId: '',
			healthEventId: '',
			companionIds: [ED, EIN].sort()
		});
	});

	it('leaves the amounts blank when the currency differs', async () => {
		const id = insert(original, {}, 'EUR');
		const data = await open(newPage.load, { query: `/new?copy=${id}` });
		expect(data.values.lines).toEqual([
			{ amount: '', category: 'daycare' },
			{ amount: '', category: 'treats' }
		]);
	});

	it("ignores another pet's expense", async () => {
		const id = insert({ ...original, companionIds: [ED] });
		const data = await open(newPage.load, { query: `/new?copy=${id}` });
		expect(data.values.title).toBe('');
	});
});
