import { describe, it, expect, beforeAll } from 'vitest';
import { db, schema } from '#lib/server/db/index.js';
import { insertExpense } from '#lib/server/expenses.js';
import type { RecordedCost } from '#lib/server/recorded-costs.js';
import { load } from './+page.server';

const PET = 'dl-pet';
const OTHER = 'dl-other';
const NOW = new Date(2026, 10, 10, 12, 0, 0);
const costed = {
	supplyId: 'dl-linked',
	type: 'purchase',
	at: NOW,
	costMinor: 6000,
	currency: 'USD'
} as const;
let expenseId: string;

async function loadFor(companionId: string) {
	const event = {
		params: { companionId },
		locals: { user: { id: 'dl-user', role: 'member' }, locale: 'en' },
		parent: async () => ({ companion: { id: companionId } })
	};
	return (await (load as unknown as (e: never) => Promise<unknown>)(event as never)) as {
		purchaseByDocument: Record<string, { supplyId: string; supplyName: string }>;
		costsByDocument: Record<string, RecordedCost[]>;
	};
}

beforeAll(async () => {
	await db.insert(schema.companions).values([
		{ id: PET, name: 'Ein' },
		{ id: OTHER, name: 'Other' }
	]);
	await db.insert(schema.supplies).values([
		{ id: 'dl-linked', name: 'Kibble', kind: 'counted', quantity: 1 },
		{ id: 'dl-unlinked', name: 'Treats', kind: 'counted', quantity: 1 },
		{ id: 'dl-litter', name: 'Litter', kind: 'counted', quantity: 1 }
	]);
	await db.insert(schema.supplyCompanions).values([
		{ supplyId: 'dl-linked', companionId: PET },
		{ supplyId: 'dl-unlinked', companionId: OTHER },
		{ supplyId: 'dl-litter', companionId: PET }
	]);
	await db.insert(schema.documents).values(
		['dl-doc-linked', 'dl-doc-unlinked', 'dl-doc-costed', 'dl-doc-mixed', 'dl-doc-bare'].map(
			(id) => ({
				id,
				companionId: PET,
				filename: `${id}.pdf`,
				storageKey: id,
				title: id,
				mimeType: 'application/pdf'
			})
		)
	);
	await db.insert(schema.supplyEvents).values([
		{ id: 'dl-e1', supplyId: 'dl-linked', type: 'purchase', at: NOW, documentId: 'dl-doc-linked' },
		{
			id: 'dl-e2',
			supplyId: 'dl-unlinked',
			type: 'purchase',
			at: NOW,
			documentId: 'dl-doc-unlinked'
		},
		{ id: 'dl-e3', ...costed, documentId: 'dl-doc-costed' },
		// One receipt for a purchase with a cost and one without.
		{ id: 'dl-e4', ...costed, documentId: 'dl-doc-mixed' },
		{ id: 'dl-e5', supplyId: 'dl-litter', type: 'purchase', at: NOW, documentId: 'dl-doc-mixed' }
	]);
	await db.insert(schema.supplyPurchaseCompanions).values([
		{ eventId: 'dl-e3', companionId: PET },
		{ eventId: 'dl-e4', companionId: PET }
	]);
	expenseId = db.transaction((tx) =>
		insertExpense(
			tx,
			{
				title: 'Shampoo',
				merchant: null,
				spentOn: '2026-11-12',
				lines: [{ category: 'grooming', amountMinor: 900 }],
				companionIds: [PET],
				note: null
			},
			{ documentId: 'dl-doc-costed', healthEventId: null, currency: 'USD', createdBy: null }
		)
	);
});

describe('documents load', () => {
	it('links a receipt only to a supply still linked to this pet', async () => {
		const { purchaseByDocument } = await loadFor(PET);
		expect(purchaseByDocument['dl-doc-linked']).toEqual({
			supplyId: 'dl-linked',
			supplyName: 'Kibble'
		});
		expect(purchaseByDocument['dl-doc-unlinked']).toBeUndefined();
	});

	it('lists the costs on each document', async () => {
		const { costsByDocument } = await loadFor(PET);
		expect(costsByDocument['dl-doc-costed']).toMatchObject([
			{ key: 'supply:dl-e3', title: 'Kibble', amountMinor: 6000 },
			{ key: `expense:${expenseId}`, title: 'Shampoo', amountMinor: 900 }
		]);
		expect(costsByDocument['dl-doc-linked']).toBeUndefined();
		expect(costsByDocument['dl-doc-bare']).toBeUndefined();
	});

	it('leaves a purchase listed as a cost out of the purchase links', async () => {
		const { purchaseByDocument, costsByDocument } = await loadFor(PET);
		expect(purchaseByDocument['dl-doc-costed']).toBeUndefined();
		expect(costsByDocument['dl-doc-mixed'].map((c) => c.key)).toEqual(['supply:dl-e4']);
		expect(purchaseByDocument['dl-doc-mixed']).toEqual({
			supplyId: 'dl-litter',
			supplyName: 'Litter'
		});
	});
});
