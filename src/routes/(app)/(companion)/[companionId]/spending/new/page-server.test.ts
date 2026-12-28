import { beforeAll, describe, expect, it } from 'vitest';
import { db, schema } from '#lib/server/db/index.js';
import { insertExpense, type ExpenseLinks } from '#lib/server/expenses.js';
import type { RecordedCost } from '#lib/server/recorded-costs.js';
import { addDaysYmd, localDateISO } from '#lib/date.js';
import { MAX_EXPENSE_TITLE_LEN, type ExpenseFormValues } from '#lib/spending.js';
import { load } from './+page.server';

const PET = 'sn-pet';
const OTHER = 'sn-other';
const today = localDateISO();
const longTitle = 'x'.repeat(MAX_EXPENSE_TITLE_LEN + 20);

async function document(
	id: string,
	more: Partial<typeof schema.documents.$inferInsert> = {}
): Promise<void> {
	await db.insert(schema.documents).values({
		id,
		companionId: PET,
		filename: `${id}.pdf`,
		storageKey: id,
		title: `Title of ${id}`,
		mimeType: 'application/pdf',
		...more
	});
}

async function event(
	id: string,
	more: Partial<typeof schema.healthEvents.$inferInsert> = {}
): Promise<void> {
	await db.insert(schema.healthEvents).values({
		id,
		companionId: PET,
		type: 'vet_visit',
		title: `Title of ${id}`,
		occurredAt: new Date(2026, 4, 2, 12),
		...more
	});
}

function expense(links: Partial<ExpenseLinks>, title: string, amountMinor: number) {
	return db.transaction((tx) =>
		insertExpense(
			tx,
			{
				title,
				merchant: null,
				spentOn: '2026-05-02',
				lines: [{ category: 'medical', amountMinor }],
				companionIds: [PET],
				note: null
			},
			{ documentId: null, healthEventId: null, ...links, currency: 'USD', createdBy: null }
		)
	);
}

type Linked = { id: string; title: string } | null;
type Data = {
	values: ExpenseFormValues;
	document: Linked;
	healthEvent: Linked;
	recordedCosts: RecordedCost[];
};
function open(query: string) {
	return load({
		params: { companionId: PET },
		locals: { user: { id: 'sn-user', role: 'member' }, locale: 'en' },
		parent: async () => ({ companion: { id: PET, isActive: true } }),
		url: new URL(`http://localhost/${PET}/spending/new${query}`)
	} as never) as Promise<Data>;
}

const blank = {
	document: null,
	healthEvent: null,
	recordedCosts: [],
	values: {
		title: '',
		date: today,
		lines: [{ amount: '', category: '' }],
		companionIds: [PET],
		documentId: '',
		healthEventId: ''
	}
};

let visitExpense: string;

beforeAll(async () => {
	await db.insert(schema.companions).values([
		{ id: PET, name: 'Ein' },
		{ id: OTHER, name: 'Other' }
	]);
	await event('sn-visit');
	await event('sn-late', { occurredAt: new Date(2026, 4, 2, 23, 30) });
	await event('sn-early', { occurredAt: new Date(2026, 4, 2, 0, 30), title: longTitle });
	await event('sn-future', { occurredAt: new Date(Date.now() + 3 * 86_400_000) });
	await event('sn-incident', { type: 'incident' });
	await event('sn-foreign-event', { companionId: OTHER });
	await document('sn-doc', { documentDate: '2026-04-30' });
	await document('sn-undated', { title: longTitle });
	await document('sn-future-doc', { documentDate: addDaysYmd(today, 1) });
	await document('sn-foreign', { companionId: OTHER, documentDate: '2026-04-30' });
	await document('sn-invoice', { documentDate: '2026-05-03', healthEventId: 'sn-visit' });
	visitExpense = await expense({ healthEventId: 'sn-visit' }, 'Checkup', 21200);
	await expense({ documentId: 'sn-foreign' }, 'Not yours', 100);
	await expense({ healthEventId: 'sn-incident' }, 'Bandage', 100);
});

describe('new expense from a document', () => {
	it('starts with its title and date, linked, with no category chosen', async () => {
		expect(await open('?document=sn-doc')).toMatchObject({
			document: { id: 'sn-doc', title: 'Title of sn-doc' },
			healthEvent: null,
			recordedCosts: [],
			values: {
				title: 'Title of sn-doc',
				date: '2026-04-30',
				lines: [{ amount: '', category: '' }],
				companionIds: [PET],
				documentId: 'sn-doc',
				healthEventId: ''
			}
		});
	});

	it('uses today without a document date and cuts a long title', async () => {
		const { values, document } = await open('?document=sn-undated');
		expect(values.date).toBe(today);
		expect(values.title).toBe('x'.repeat(MAX_EXPENSE_TITLE_LEN));
		expect(document?.title).toBe(longTitle);
	});

	it('turns a future date into today', async () => {
		expect((await open('?document=sn-future-doc')).values).toMatchObject({
			documentId: 'sn-future-doc',
			date: today
		});
	});

	it('links only the document when it belongs to a visit, but lists what the visit cost', async () => {
		const data = await open('?document=sn-invoice');
		expect(data.values).toMatchObject({ documentId: 'sn-invoice', healthEventId: '' });
		expect(data.healthEvent).toBeNull();
		expect(data.recordedCosts).toEqual([
			{
				key: `expense:${visitExpense}`,
				source: 'expense',
				title: 'Checkup',
				categories: ['medical'],
				amountMinor: 21200,
				currency: 'USD',
				href: `/${PET}/spending/${visitExpense}`
			}
		]);
	});

	it.each(['sn-foreign', 'nope', ''])('ignores document %j', async (id) => {
		expect(await open(`?document=${id}`)).toMatchObject(blank);
	});
});

describe('new expense from a health event', () => {
	it('starts with its title, local day and Medical, linked', async () => {
		const data = await open('?healthEvent=sn-visit');
		expect(data).toMatchObject({
			document: null,
			healthEvent: { id: 'sn-visit', title: 'Title of sn-visit' },
			values: {
				title: 'Title of sn-visit',
				date: '2026-05-02',
				lines: [{ amount: '', category: 'medical' }],
				documentId: '',
				healthEventId: 'sn-visit'
			}
		});
		expect(data.recordedCosts.map((c) => c.key)).toEqual([`expense:${visitExpense}`]);
	});

	it('keeps the local day at both ends of it', async () => {
		expect((await open('?healthEvent=sn-late')).values.date).toBe('2026-05-02');
		const early = (await open('?healthEvent=sn-early')).values;
		expect(early.date).toBe('2026-05-02');
		expect(early.title).toHaveLength(MAX_EXPENSE_TITLE_LEN);
	});

	it('turns a future date into today', async () => {
		expect((await open('?healthEvent=sn-future')).values).toMatchObject({
			healthEventId: 'sn-future',
			date: today
		});
	});

	it.each(['sn-incident', 'sn-foreign-event', 'nope'])('ignores event %j', async (id) => {
		expect(await open(`?healthEvent=${id}`)).toMatchObject(blank);
	});
});

it('a copy wins over a link', async () => {
	const data = await open(`?copy=${visitExpense}&document=sn-invoice&healthEvent=sn-visit`);
	expect(data).toMatchObject({
		copiedId: visitExpense,
		document: null,
		healthEvent: null,
		recordedCosts: [],
		values: { title: 'Checkup', documentId: '', healthEventId: '' }
	});
	expect(await open('?copy=nope&document=sn-invoice')).toMatchObject(blank);
});
