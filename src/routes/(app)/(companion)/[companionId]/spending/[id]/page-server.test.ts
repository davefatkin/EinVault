import { beforeAll, describe, expect, it } from 'vitest';
import { db, schema } from '#lib/server/db/index.js';
import { insertExpense, type ExpenseLinks } from '#lib/server/expenses.js';
import type { RecordedCost } from '#lib/server/recorded-costs.js';
import { load } from './+page.server';

const PET = 'sd-pet';

function expense(links: Partial<ExpenseLinks>, title: string) {
	return db.transaction((tx) =>
		insertExpense(
			tx,
			{
				title,
				merchant: null,
				spentOn: '2026-05-02',
				lines: [{ category: 'medical', amountMinor: 100 }],
				companionIds: [PET],
				note: null
			},
			{ documentId: null, healthEventId: null, ...links, currency: 'USD', createdBy: null }
		)
	);
}

function open(id: string) {
	return load({
		params: { companionId: PET, id },
		locals: { user: { id: 'sd-user', role: 'member' }, locale: 'en' },
		parent: async () => ({ companion: { id: PET } })
	} as never) as Promise<{ otherCosts: RecordedCost[] }>;
}

let exam: string;
let lab: string;
let toy: string;

beforeAll(async () => {
	await db.insert(schema.companions).values({ id: PET, name: 'Ein' });
	await db.insert(schema.healthEvents).values({
		id: 'sd-visit',
		companionId: PET,
		type: 'vet_visit',
		title: 'Checkup',
		occurredAt: new Date(2026, 4, 2, 12)
	});
	await db.insert(schema.documents).values({
		id: 'sd-invoice',
		companionId: PET,
		healthEventId: 'sd-visit',
		filename: 'sd-invoice.pdf',
		storageKey: 'sd-invoice',
		title: 'Invoice',
		mimeType: 'application/pdf'
	});
	exam = await expense({ healthEventId: 'sd-visit' }, 'Exam');
	lab = await expense({ documentId: 'sd-invoice' }, 'Lab work');
	toy = await expense({}, 'Rope');
});

describe('expense page load', () => {
	it('lists the other costs of the same visit, never the expense itself', async () => {
		expect((await open(exam)).otherCosts.map((c) => c.title)).toEqual(['Lab work']);
		expect((await open(lab)).otherCosts.map((c) => c.title)).toEqual(['Exam']);
	});

	it('lists nothing without links', async () => {
		expect((await open(toy)).otherCosts).toEqual([]);
	});
});
