import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { db, schema } from '#lib/server/db/index.js';
import { generateId } from '#lib/server/utils.js';
import { MAX_NOTE_LEN } from '#lib/textLimits.js';
import {
	deleteExpense,
	getExpense,
	insertExpense,
	linkError,
	listMerchants,
	parseExpenseForm,
	updateExpense,
	type ExpenseInput,
	type ExpenseLinks
} from './expenses';

const C1 = 'c-exp-1';
const C2 = 'c-exp-2';
const C3 = 'c-exp-3';
const U1 = 'u-exp-1';
const TODAY = '2026-11-09';
const DOC = 'doc-exp-1';
const EVENT = 'he-exp-1';
const INCIDENT = 'he-exp-2';
const NO_LINKS: ExpenseLinks = { documentId: null, healthEventId: null };

function form(fields: Record<string, string | string[]> = {}): FormData {
	const data = new FormData();
	const all = { amount: '84.00', category: 'food', date: TODAY, companionIds: C1, ...fields };
	for (const [key, value] of Object.entries(all))
		for (const v of Array.isArray(value) ? value : [value]) data.append(key, v);
	return data;
}
const parse = (fields?: Record<string, string | string[]>, currency = 'USD') =>
	parseExpenseForm(form(fields), { today: TODAY, currency });
const errorOf = (fields: Record<string, string | string[]>, currency?: string) => {
	const result = parse(fields, currency);
	return result.ok ? null : result.error;
};

function input(p: Partial<ExpenseInput> = {}): ExpenseInput {
	return {
		title: 'Checkup',
		merchant: 'Vet Co',
		spentOn: TODAY,
		lines: [
			{ category: 'medical', amountMinor: 5000 },
			{ category: 'food', amountMinor: 1200 }
		],
		companionIds: [C1, C2],
		note: 'Paid by card',
		...p
	};
}
const insert = (
	p: Partial<ExpenseInput> = {},
	links: ExpenseLinks = NO_LINKS,
	currency = 'USD'
): string =>
	db.transaction((tx) => insertExpense(tx, input(p), { ...links, currency, createdBy: U1 }));
const update = (id: string, p: Partial<ExpenseInput>, links: ExpenseLinks = NO_LINKS) =>
	db.transaction((tx) => updateExpense(tx, id, input(p), links));
const check = (links: ExpenseLinks, companionIds: string[]) =>
	db.transaction((tx) => linkError(tx, links, companionIds));

beforeAll(async () => {
	await db.insert(schema.companions).values([
		{ id: C1, name: 'Ein' },
		{ id: C2, name: 'Edward', isActive: false },
		{ id: C3, name: 'Faye' }
	]);
	await db
		.insert(schema.users)
		.values({ id: U1, username: 'exp1', displayName: 'Dave', role: 'member', passwordHash: 'x' });
	await db.insert(schema.documents).values({
		id: DOC,
		companionId: C1,
		filename: 'doc-exp-1.png',
		provider: 'local',
		storageKey: 'documents/c-exp-1/doc-exp-1.png',
		title: 'Receipt: Checkup',
		category: 'receipt',
		mimeType: 'image/png',
		uploadedBy: U1
	});
	await db.insert(schema.healthEvents).values([
		{
			id: EVENT,
			companionId: C2,
			type: 'vet_visit',
			title: 'Annual visit',
			occurredAt: new Date(2026, 10, 9, 12),
			loggedBy: U1
		},
		{
			id: INCIDENT,
			companionId: C1,
			type: 'incident',
			title: 'Limping',
			occurredAt: new Date(2026, 10, 9, 12),
			loggedBy: U1
		}
	]);
});

describe('parseExpenseForm', () => {
	it('reads one line with either decimal separator', () => {
		for (const amount of ['84.00', '84,00']) {
			const result = parse({ amount });
			expect(result.ok && result.value.lines).toEqual([{ category: 'food', amountMinor: 8400 }]);
		}
	});

	it('pairs repeated amounts and categories and de-duplicates pets', () => {
		const result = parse({
			amount: ['10', '2.50'],
			category: ['toys', 'food'],
			title: '  Shopping ',
			merchant: ' Pet Shop ',
			note: ' two things ',
			companionIds: [C1, C2, C1]
		});
		expect(result).toEqual({
			ok: true,
			value: {
				title: 'Shopping',
				merchant: 'Pet Shop',
				spentOn: TODAY,
				lines: [
					{ category: 'toys', amountMinor: 1000 },
					{ category: 'food', amountMinor: 250 }
				],
				companionIds: [C1, C2],
				note: 'two things'
			}
		});
	});

	it('turns a blank title, merchant and note into null', () => {
		const result = parse({ title: ' ', merchant: '', note: '  ' });
		expect(result.ok && result.value).toMatchObject({ title: null, merchant: null, note: null });
	});

	it('rejects bad amounts', () => {
		expect(errorOf({ amount: '1,234' })).toBe('error.invalidCost');
		expect(errorOf({ amount: '1,234.56' })).toBe('error.invalidCost');
		expect(errorOf({ amount: '' })).toBe('error.expenseAmount');
		expect(errorOf({ amount: '0' })).toBe('error.expenseAmount');
		expect(errorOf({ amount: [], category: [] })).toBe('error.expenseAmount');
		expect(errorOf({ amount: '84.00' }, 'JPY')).toBe('error.invalidCost');
	});

	it('caps each amount and the total', () => {
		expect(errorOf({ amount: '10000000.00' })).toBeNull();
		expect(errorOf({ amount: '10000000.01' })).toBe('error.expenseAmountTooLarge');
		expect(errorOf({ amount: ['10000000', '0.01'], category: ['food', 'toys'] })).toBe(
			'error.expenseAmountTooLarge'
		);
	});

	it('rejects bad categories', () => {
		expect(errorOf({ category: 'rockets' })).toBe('error.expenseCategory');
		expect(errorOf({ amount: ['1', '2'] })).toBe('error.expenseCategory');
		expect(errorOf({ category: ['food', 'toys'] })).toBe('error.expenseCategory');
		expect(errorOf({ amount: ['1', '2'], category: ['food', 'food'] })).toBe(
			'error.expenseDuplicateCategory'
		);
	});

	it('rejects a year typed wrong', () => {
		for (const date of ['0202-05-01', '0001-01-01', '1899-12-31'])
			expect(errorOf({ date }), date).toBe('error.invalidDate');
		expect(errorOf({ date: '1900-01-01' })).toBeNull();
	});

	it('rejects a missing, invalid or future date', () => {
		expect(errorOf({ date: [] })).toBe('error.invalidDate');
		expect(errorOf({ date: '2026-02-30' })).toBe('error.invalidDate');
		expect(errorOf({ date: '2026-11-10' })).toBe('error.expenseInFuture');
	});

	it('rejects over-long text and says the limit', () => {
		expect(parse({ title: 'x'.repeat(201) })).toEqual({
			ok: false,
			error: 'error.expenseTitleTooLong',
			vars: { max: 200 }
		});
		expect(parse({ merchant: 'x'.repeat(201) })).toEqual({
			ok: false,
			error: 'error.expenseMerchantTooLong',
			vars: { max: 200 }
		});
		expect(parse({ note: 'x'.repeat(MAX_NOTE_LEN + 1) })).toEqual({
			ok: false,
			error: 'error.noteTooLong',
			vars: { max: MAX_NOTE_LEN }
		});
	});
});

describe('insertExpense and getExpense', () => {
	it('reads back lines in order, pets by name and both links', async () => {
		const id = insert({}, { documentId: DOC, healthEventId: EVENT });
		const expected = {
			id,
			title: 'Checkup',
			merchant: 'Vet Co',
			spentOn: TODAY,
			currency: 'USD',
			lines: [
				{ category: 'medical', amountMinor: 5000 },
				{ category: 'food', amountMinor: 1200 }
			],
			companions: [
				{ id: C2, name: 'Edward', isActive: false },
				{ id: C1, name: 'Ein', isActive: true }
			],
			note: 'Paid by card',
			createdBy: U1,
			// The document is filed under C1 whichever pet's page reads it.
			document: {
				id: DOC,
				title: 'Receipt: Checkup',
				url: `/api/documents/${C1}/doc-exp-1.png`,
				companionId: C1
			},
			healthEvent: { id: EVENT, title: 'Annual visit', companionId: C2 }
		};
		expect(await getExpense(C1, id)).toEqual(expected);
		expect(await getExpense(C2, id)).toEqual(expected);
	});

	it('orders lines by position, not by insertion', async () => {
		const id = insert();
		await db
			.update(schema.expenseLines)
			.set({ position: sql`1 - ${schema.expenseLines.position}` })
			.where(eq(schema.expenseLines.expenseId, id));
		expect((await getExpense(C1, id))?.lines.map((l) => l.category)).toEqual(['food', 'medical']);
	});

	it('is null for a pet that is not on it, and for an unknown id', async () => {
		const id = insert();
		expect(await getExpense(C3, id)).toBeNull();
		expect(await getExpense(C1, 'nope')).toBeNull();
	});
});

describe('updateExpense', () => {
	it('replaces lines, pets and links and keeps the currency', async () => {
		const id = insert({}, { documentId: DOC, healthEventId: EVENT }, 'EUR');
		const ok = update(id, {
			title: null,
			lines: [{ category: 'food', amountMinor: 900 }],
			companionIds: [C3]
		});
		expect(ok).toBe(true);
		expect(await getExpense(C1, id)).toBeNull();
		expect(await getExpense(C3, id)).toMatchObject({
			title: null,
			currency: 'EUR',
			createdBy: U1,
			lines: [{ category: 'food', amountMinor: 900 }],
			companions: [{ id: C3, name: 'Faye', isActive: true }],
			document: null,
			healthEvent: null
		});
	});

	it('is false for an unknown id and writes nothing', async () => {
		expect(update('nope', {})).toBe(false);
		const lines = await db
			.select()
			.from(schema.expenseLines)
			.where(eq(schema.expenseLines.expenseId, 'nope'));
		expect(lines).toEqual([]);
	});
});

describe('deleteExpense', () => {
	it('removes the lines and pet links and keeps the document', async () => {
		const id = insert({}, { documentId: DOC, healthEventId: null });
		expect(await deleteExpense(id)).toBe(true);
		expect(await deleteExpense(id)).toBe(false);
		for (const table of [schema.expenseLines, schema.expenseCompanions])
			expect(await db.select().from(table).where(eq(table.expenseId, id))).toEqual([]);
		expect(
			await db.query.documents.findFirst({ where: eq(schema.documents.id, DOC) })
		).toBeDefined();
	});
});

describe('linkError', () => {
	it('is null with no links, and when each linked pet is checked', () => {
		expect(check(NO_LINKS, [])).toBeNull();
		expect(check({ documentId: DOC, healthEventId: EVENT }, [C1, C2])).toBeNull();
	});

	it('reports a deleted document or health event as gone', () => {
		expect(check({ documentId: 'gone', healthEventId: null }, [C1])).toBe('error.expenseLinkGone');
		expect(check({ documentId: null, healthEventId: 'gone' }, [C1])).toBe('error.expenseLinkGone');
	});

	it('refuses an incident, which takes no costs', () => {
		expect(check({ documentId: null, healthEventId: INCIDENT }, [C1])).toBe(
			'error.expenseLinkGone'
		);
	});

	it('reports a link belonging to an unchecked pet', () => {
		expect(check({ documentId: DOC, healthEventId: null }, [C2])).toBe('error.expenseLinkPet');
		expect(check({ documentId: null, healthEventId: EVENT }, [C1])).toBe('error.expenseLinkPet');
	});

	it('reports gone before mismatched', () => {
		expect(check({ documentId: DOC, healthEventId: 'gone' }, [C3])).toBe('error.expenseLinkGone');
		expect(check({ documentId: 'gone', healthEventId: EVENT }, [C3])).toBe('error.expenseLinkGone');
	});
});

describe('listMerchants', () => {
	const SUPPLY = 'sup-exp-1';
	const bought = (
		merchant: string | null,
		at: Date,
		type: 'purchase' | 'correction' = 'purchase'
	) =>
		db
			.insert(schema.supplyEvents)
			.values({ id: generateId(15), supplyId: SUPPLY, type, at, merchant });

	beforeAll(async () => {
		await db
			.insert(schema.supplies)
			.values({ id: SUPPLY, name: 'Kibble', kind: 'counted', category: 'food' });
	});

	beforeEach(async () => {
		await db.delete(schema.expenses);
		await db.delete(schema.supplyEvents);
	});

	it('lists each merchant once, most recently spent first', async () => {
		insert({ merchant: 'Older', spentOn: '2026-01-01' });
		insert({ merchant: 'Repeat', spentOn: '2025-06-01' });
		insert({ merchant: 'Newer', spentOn: '2026-03-01' });
		insert({ merchant: 'Repeat', spentOn: '2026-05-01' });
		insert({ merchant: null, spentOn: '2026-06-01' });
		expect(await listMerchants()).toEqual(['Repeat', 'Newer', 'Older']);
		expect(await listMerchants(2)).toEqual(['Repeat', 'Newer']);
	});

	it('merges purchases, with or without a cost, into the same order', async () => {
		insert({ merchant: 'Older', spentOn: '2026-01-01' });
		await bought('Middle', new Date(2026, 1, 1, 12));
		insert({ merchant: 'Newer', spentOn: '2026-03-01' });
		await bought('Older', new Date(2026, 3, 1, 12));
		await bought(null, new Date(2026, 4, 1, 12));
		await bought('Not bought', new Date(2026, 4, 1, 12), 'correction');
		expect(await listMerchants()).toEqual(['Older', 'Newer', 'Middle']);
		expect(await listMerchants(2)).toEqual(['Older', 'Newer']);
	});

	it('sorts a purchase by its local day', async () => {
		const tz = process.env.TZ;
		process.env.TZ = 'America/New_York';
		try {
			// 22:00 on April 1 is already April 2 in UTC.
			await bought('Late purchase', new Date(2026, 3, 1, 22));
			const id = insert({ merchant: 'Same day', spentOn: '2026-04-01' });
			// Same local day, so the later time of entry goes first.
			await db
				.update(schema.expenses)
				.set({ createdAt: new Date(2026, 3, 1, 23) })
				.where(eq(schema.expenses.id, id));
			expect(await listMerchants()).toEqual(['Same day', 'Late purchase']);
		} finally {
			if (tz === undefined) delete process.env.TZ;
			else process.env.TZ = tz;
		}
	});
});
