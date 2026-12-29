import { and, asc, desc, eq, isNotNull, ne, sql } from 'drizzle-orm';
import { unionAll } from 'drizzle-orm/sqlite-core';
import { db, schema } from '#lib/server/db/index.js';
import { generateId } from '#lib/server/utils.js';
import { exceedsLen, isValidDate, parseIdArray } from '#lib/server/validation.js';
import type { Tx } from '#lib/server/db/tx.js';
import type { MessageKey } from '#lib/i18n/index.js';
import { EXPENSE_CATEGORIES } from '#lib/activityTypes.js';
import { documentUrl } from '#lib/dayItems.js';
import { parseMoney } from '#lib/money.js';
import { MAX_NOTE_LEN } from '#lib/textLimits.js';
import {
	MAX_EXPENSE_AMOUNT_MINOR,
	MAX_EXPENSE_TITLE_LEN,
	MAX_MERCHANT_LEN,
	MIN_EXPENSE_DATE,
	type SpendingLine,
	type SpendingPet
} from '#lib/spending.js';

export interface ExpenseInput {
	title: string | null;
	merchant: string | null;
	/** Local date, YYYY-MM-DD. */
	spentOn: string;
	lines: SpendingLine[];
	companionIds: string[];
	note: string | null;
}

export interface ExpenseLinks {
	documentId: string | null;
	healthEventId: string | null;
}

type ParseError = { ok: false; error: MessageKey; vars?: Record<string, string | number> };

/** A form's `merchant`, trimmed; blank is null. Expenses and supply purchases share it. */
export function parseMerchant(data: FormData): { ok: true; value: string | null } | ParseError {
	const merchant = String(data.get('merchant') ?? '').trim();
	if (exceedsLen(merchant, MAX_MERCHANT_LEN))
		return { ok: false, error: 'error.expenseMerchantTooLong', vars: { max: MAX_MERCHANT_LEN } };
	return { ok: true, value: merchant || null };
}

/** `amount` and `category` repeat and pair up by position. */
function parseLines(
	data: FormData,
	currency: string
): { ok: true; value: SpendingLine[] } | ParseError {
	const amounts = data.getAll('amount');
	const categories = data.getAll('category');
	if (amounts.length !== categories.length) return { ok: false, error: 'error.expenseCategory' };
	if (amounts.length === 0) return { ok: false, error: 'error.expenseAmount' };

	const lines: SpendingLine[] = [];
	let total = 0;
	for (const [i, raw] of amounts.entries()) {
		const amountMinor = parseMoney(String(raw), currency);
		if (amountMinor === 'invalid') return { ok: false, error: 'error.invalidCost' };
		if (!amountMinor) return { ok: false, error: 'error.expenseAmount' };
		total += amountMinor;
		// The total is capped too, so a single oversized line fails here as well.
		if (total > MAX_EXPENSE_AMOUNT_MINOR)
			return { ok: false, error: 'error.expenseAmountTooLarge' };
		const category = EXPENSE_CATEGORIES.find((c) => c === categories[i]);
		if (!category) return { ok: false, error: 'error.expenseCategory' };
		if (lines.some((l) => l.category === category))
			return { ok: false, error: 'error.expenseDuplicateCategory' };
		lines.push({ category, amountMinor });
	}
	return { ok: true, value: lines };
}

/**
 * Read the expense form. The caller checks that the pets exist and that at
 * least one of them is active.
 */
export function parseExpenseForm(
	data: FormData,
	opts: { today: string; currency: string }
): { ok: true; value: ExpenseInput } | ParseError {
	const text = (key: string) => String(data.get(key) ?? '').trim();
	const lines = parseLines(data, opts.currency);
	if (!lines.ok) return lines;

	const spentOn = text('date');
	if (!isValidDate(spentOn) || spentOn < MIN_EXPENSE_DATE)
		return { ok: false, error: 'error.invalidDate' };
	if (spentOn > opts.today) return { ok: false, error: 'error.expenseInFuture' };

	const title = text('title');
	if (exceedsLen(title, MAX_EXPENSE_TITLE_LEN))
		return {
			ok: false,
			error: 'error.expenseTitleTooLong',
			vars: { max: MAX_EXPENSE_TITLE_LEN }
		};
	const merchant = parseMerchant(data);
	if (!merchant.ok) return merchant;
	const note = text('note');
	if (exceedsLen(note, MAX_NOTE_LEN))
		return { ok: false, error: 'error.noteTooLong', vars: { max: MAX_NOTE_LEN } };

	return {
		ok: true,
		value: {
			title: title || null,
			merchant: merchant.value,
			spentOn,
			lines: lines.value,
			companionIds: parseIdArray(data.getAll('companionIds')),
			note: note || null
		}
	};
}

function editableFields(input: ExpenseInput, links: ExpenseLinks) {
	return {
		title: input.title,
		merchant: input.merchant,
		spentOn: input.spentOn,
		note: input.note,
		documentId: links.documentId,
		healthEventId: links.healthEventId
	};
}

function insertChildren(tx: Tx, expenseId: string, input: ExpenseInput) {
	tx.insert(schema.expenseLines)
		.values(
			input.lines.map((line, position) => ({
				id: generateId(15),
				expenseId,
				category: line.category,
				amountMinor: line.amountMinor,
				position
			}))
		)
		.run();
	if (input.companionIds.length === 0) return;
	tx.insert(schema.expenseCompanions)
		.values(input.companionIds.map((companionId) => ({ expenseId, companionId })))
		.run();
}

/** Insert an expense in the caller's transaction and return its id. */
export function insertExpense(
	tx: Tx,
	input: ExpenseInput,
	p: ExpenseLinks & { currency: string; createdBy: string | null }
): string {
	const id = generateId(15);
	tx.insert(schema.expenses)
		.values({ id, ...editableFields(input, p), currency: p.currency, createdBy: p.createdBy })
		.run();
	insertChildren(tx, id, input);
	return id;
}

/** Replace an expense's fields, lines and pets; false when it is gone. */
export function updateExpense(
	tx: Tx,
	id: string,
	input: ExpenseInput,
	links: ExpenseLinks
): boolean {
	const updated = tx
		.update(schema.expenses)
		.set(editableFields(input, links))
		.where(eq(schema.expenses.id, id))
		.returning({ id: schema.expenses.id })
		.all();
	if (updated.length === 0) return false;
	tx.delete(schema.expenseLines).where(eq(schema.expenseLines.expenseId, id)).run();
	tx.delete(schema.expenseCompanions).where(eq(schema.expenseCompanions.expenseId, id)).run();
	insertChildren(tx, id, input);
	return true;
}

/** Delete an expense with its lines and pet links; a linked document stays. */
export async function deleteExpense(id: string): Promise<boolean> {
	const rows = await db
		.delete(schema.expenses)
		.where(eq(schema.expenses.id, id))
		.returning({ id: schema.expenses.id });
	return rows.length > 0;
}

/**
 * Null when there is nothing wrong, including when there are no links.
 * 'error.expenseLinkGone' when a linked row no longer exists or is an incident
 * (they take no costs, and no other event can become one), else
 * 'error.expenseLinkPet' when one belongs to a pet not in `companionIds`.
 * On edit, `before` is what is saved now: a link it already has is accepted
 * when the row's pet wasn't on the expense then either.
 */
export function linkError(
	tx: Tx,
	links: ExpenseLinks,
	companionIds: string[],
	before?: { links: ExpenseLinks; companionIds: string[] }
): MessageKey | null {
	const found: { owner: string | undefined; unchanged: boolean }[] = [];
	if (links.documentId !== null)
		found.push({
			owner: tx
				.select({ companionId: schema.documents.companionId })
				.from(schema.documents)
				.where(eq(schema.documents.id, links.documentId))
				.get()?.companionId,
			unchanged: links.documentId === before?.links.documentId
		});
	if (links.healthEventId !== null)
		found.push({
			owner: tx
				.select({ companionId: schema.healthEvents.companionId })
				.from(schema.healthEvents)
				.where(
					and(
						eq(schema.healthEvents.id, links.healthEventId),
						ne(schema.healthEvents.type, 'incident')
					)
				)
				.get()?.companionId,
			unchanged: links.healthEventId === before?.links.healthEventId
		});
	if (found.some((l) => l.owner === undefined)) return 'error.expenseLinkGone';
	const accepted = ({ owner, unchanged }: (typeof found)[number]) =>
		companionIds.includes(owner!) || (unchanged && !before!.companionIds.includes(owner!));
	return found.every(accepted) ? null : 'error.expenseLinkPet';
}

export type ExpenseDetail = {
	id: string;
	title: string | null;
	merchant: string | null;
	spentOn: string;
	currency: string;
	lines: SpendingLine[];
	companions: SpendingPet[];
	note: string | null;
	createdBy: string | null;
	document: { id: string; title: string; url: string; companionId: string } | null;
	healthEvent: { id: string; title: string; companionId: string } | null;
};

/** One expense, or null unless this companion is on it. */
export async function getExpense(companionId: string, id: string): Promise<ExpenseDetail | null> {
	const companions = await db
		.select({
			id: schema.companions.id,
			name: schema.companions.name,
			isActive: schema.companions.isActive
		})
		.from(schema.expenseCompanions)
		.innerJoin(schema.companions, eq(schema.companions.id, schema.expenseCompanions.companionId))
		.where(eq(schema.expenseCompanions.expenseId, id))
		.orderBy(asc(schema.companions.name), asc(schema.companions.id));
	if (!companions.some((c) => c.id === companionId)) return null;

	const [row] = await db
		.select({
			expense: schema.expenses,
			document: {
				id: schema.documents.id,
				title: schema.documents.title,
				filename: schema.documents.filename,
				companionId: schema.documents.companionId
			},
			healthEvent: {
				id: schema.healthEvents.id,
				title: schema.healthEvents.title,
				companionId: schema.healthEvents.companionId
			}
		})
		.from(schema.expenses)
		.leftJoin(schema.documents, eq(schema.documents.id, schema.expenses.documentId))
		.leftJoin(schema.healthEvents, eq(schema.healthEvents.id, schema.expenses.healthEventId))
		.where(eq(schema.expenses.id, id));
	if (!row) return null;
	const lines = await db
		.select({
			category: schema.expenseLines.category,
			amountMinor: schema.expenseLines.amountMinor
		})
		.from(schema.expenseLines)
		.where(eq(schema.expenseLines.expenseId, id))
		.orderBy(asc(schema.expenseLines.position));

	const { expense, document, healthEvent } = row;
	return {
		id: expense.id,
		title: expense.title,
		merchant: expense.merchant,
		spentOn: expense.spentOn,
		currency: expense.currency,
		lines,
		companions,
		note: expense.note,
		createdBy: expense.createdBy,
		document: document && {
			id: document.id,
			title: document.title,
			url: documentUrl(document.companionId, document.filename),
			companionId: document.companionId
		},
		healthEvent
	};
}

/**
 * Earlier stores from expenses and supply purchases, each once, the most
 * recently used first.
 */
export async function listMerchants(limit = 100): Promise<string[]> {
	const used = unionAll(
		db
			.select({
				merchant: schema.expenses.merchant,
				day: sql<string>`${schema.expenses.spentOn}`.as('day'),
				time: sql<number>`${schema.expenses.createdAt}`.as('time')
			})
			.from(schema.expenses)
			.where(isNotNull(schema.expenses.merchant)),
		db
			.select({
				merchant: schema.supplyEvents.merchant,
				// The local day, as an expense's date is.
				day: sql<string>`date(${schema.supplyEvents.at}, 'unixepoch', 'localtime')`.as('day'),
				time: sql<number>`${schema.supplyEvents.at}`.as('time')
			})
			.from(schema.supplyEvents)
			.where(and(eq(schema.supplyEvents.type, 'purchase'), isNotNull(schema.supplyEvents.merchant)))
	).as('used');
	const rows = await db
		.select({ merchant: used.merchant })
		.from(used)
		.groupBy(used.merchant)
		.orderBy(desc(sql`max(${used.day})`), desc(sql`max(${used.time})`), asc(used.merchant))
		.limit(limit);
	return rows.map((r) => r.merchant!);
}
