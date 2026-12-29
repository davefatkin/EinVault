import { describe, it, expect, beforeAll } from 'vitest';
import { db, schema } from '#lib/server/db/index.js';
import { insertExpense, type ExpenseLinks } from './expenses';
import { costsOnDocuments, costsOnHealthEvents, relatedCosts } from './recorded-costs';

const PET = 'rc-pet';

async function event(id: string) {
	await db
		.insert(schema.healthEvents)
		.values({ id, companionId: PET, type: 'vet_visit', title: id, occurredAt: new Date() });
}

async function document(id: string, healthEventId: string | null = null) {
	await db.insert(schema.documents).values({
		id,
		companionId: PET,
		healthEventId,
		filename: `${id}.pdf`,
		storageKey: id,
		title: id,
		mimeType: 'application/pdf'
	});
}

function expense(links: Partial<ExpenseLinks>, amountMinor: number, spentOn: string) {
	return db.transaction((tx) =>
		insertExpense(
			tx,
			{
				title: null,
				merchant: null,
				spentOn,
				lines: [{ category: 'medical', amountMinor }],
				companionIds: [PET, 'rc-other'],
				note: null
			},
			{ documentId: null, healthEventId: null, ...links, currency: 'USD', createdBy: null }
		)
	);
}

async function purchase(id: string, documentId: string, day: number) {
	await db.insert(schema.supplyEvents).values({
		id,
		supplyId: 'rc-supply',
		type: 'purchase',
		at: new Date(2026, 4, day, 12),
		costMinor: 6000,
		currency: 'USD',
		documentId
	});
	await db.insert(schema.supplyPurchaseCompanions).values({ eventId: id, companionId: PET });
}

const keys = (costs: { key: string }[] | undefined) => (costs ?? []).map((c) => c.key);

let receipt: string;
let onVisit: string;
let both: string;
let onInvoice: string;
let onXray: string;

beforeAll(async () => {
	await db.insert(schema.companions).values([
		{ id: PET, name: 'Rex' },
		{ id: 'rc-other', name: 'Ace' }
	]);
	await db
		.insert(schema.supplies)
		.values({ id: 'rc-supply', name: 'Kibble', kind: 'counted', category: 'supplies' });
	await db.insert(schema.supplyCompanions).values({ supplyId: 'rc-supply', companionId: PET });

	await document('rc-receipt');
	await purchase('rc-ev', 'rc-receipt', 1);
	receipt = await expense({ documentId: 'rc-receipt' }, 2400, '2026-05-03');

	await event('rc-visit');
	await event('rc-empty');
	await document('rc-invoice', 'rc-visit');
	await document('rc-xray', 'rc-visit');
	onVisit = await expense({ healthEventId: 'rc-visit' }, 100, '2026-05-04');
	both = await expense({ healthEventId: 'rc-visit', documentId: 'rc-invoice' }, 200, '2026-05-02');
	onInvoice = await expense({ documentId: 'rc-invoice' }, 300, '2026-05-06');
	await purchase('rc-ev-xray', 'rc-xray', 5);
	onXray = 'supply:rc-ev-xray';
});

describe('costsOnDocuments', () => {
	it('lists a purchase and an expense on one receipt, oldest first, in full', async () => {
		const found = await costsOnDocuments(PET, ['rc-receipt']);
		expect(found['rc-receipt']).toEqual([
			{
				key: 'supply:rc-ev',
				source: 'supply',
				title: 'Kibble',
				categories: ['supplies'],
				amountMinor: 6000,
				currency: 'USD',
				href: `/${PET}/supplies/rc-supply`
			},
			{
				key: `expense:${receipt}`,
				source: 'expense',
				title: null,
				categories: ['medical'],
				amountMinor: 2400,
				currency: 'USD',
				href: `/${PET}/spending/${receipt}`
			}
		]);
	});

	it('keeps each document to its own costs', async () => {
		const found = await costsOnDocuments(PET, ['rc-invoice', 'rc-xray']);
		expect(keys(found['rc-invoice'])).toEqual([`expense:${both}`, `expense:${onInvoice}`]);
		expect(keys(found['rc-xray'])).toEqual([onXray]);
		expect(await costsOnDocuments(PET, [])).toEqual({});
	});
});

describe('costsOnHealthEvents', () => {
	it('lists everything on the event and its documents once', async () => {
		const found = await costsOnHealthEvents(PET, ['rc-visit', 'rc-empty']);
		expect(keys(found['rc-visit'])).toEqual([
			`expense:${both}`,
			`expense:${onVisit}`,
			onXray,
			`expense:${onInvoice}`
		]);
		expect(found['rc-empty']).toBeUndefined();
		expect(await costsOnHealthEvents(PET, [])).toEqual({});
	});

	it('takes more ids than one statement can bind', async () => {
		const ids = [...Array.from({ length: 40_000 }, (_, i) => `none-${i}`), 'rc-visit'];
		expect(keys((await costsOnHealthEvents(PET, ids))['rc-visit'])).toHaveLength(4);
		expect(keys((await costsOnDocuments(PET, [...ids, 'rc-xray']))['rc-xray'])).toEqual([onXray]);
	});
});

describe('relatedCosts', () => {
	const whole = () => [`expense:${both}`, `expense:${onVisit}`, onXray, `expense:${onInvoice}`];

	it('covers the whole event from one of its documents', async () => {
		const links = { documentId: 'rc-invoice', healthEventId: null };
		expect(keys(await relatedCosts(PET, links))).toEqual(whole());
	});

	it('gives the same set for the event', async () => {
		const links = { documentId: null, healthEventId: 'rc-visit' };
		expect(keys(await relatedCosts(PET, links))).toEqual(whole());
	});

	it('joins both links', async () => {
		const links = { documentId: 'rc-receipt', healthEventId: 'rc-visit' };
		expect(keys(await relatedCosts(PET, links))).toEqual([
			'supply:rc-ev',
			`expense:${both}`,
			`expense:${receipt}`,
			`expense:${onVisit}`,
			onXray,
			`expense:${onInvoice}`
		]);
	});

	it('leaves out the given expense', async () => {
		const links = { documentId: null, healthEventId: 'rc-visit' };
		expect(keys(await relatedCosts(PET, links, both))).toEqual(whole().slice(1));
	});

	it('is empty without links', async () => {
		expect(await relatedCosts(PET, { documentId: null, healthEventId: null })).toEqual([]);
	});
});
