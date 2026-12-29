import { and, asc, eq, gt, inArray, isNotNull, type SQL } from 'drizzle-orm';
import { db, schema } from '#lib/server/db/index.js';
import { localDateISO } from '#lib/date.js';
import type { SpendingEntry, SpendingLine, SpendingPet } from '#lib/spending.js';

/**
 * Where a record opens: under the page's pet when it is on the record, else the
 * first active pet, else the first pet. `companions` must be in name order.
 */
export function entryHref(
	companionId: string,
	companions: SpendingPet[],
	path: string
): string | null {
	const pet =
		companions.find((c) => c.id === companionId) ??
		companions.find((c) => c.isActive) ??
		companions[0];
	return pet ? `/${pet.id}/${path}` : null;
}

/** An entry with the links that tie it to documents and health events. */
export type FoundCost = {
	entry: SpendingEntry;
	documentId: string | null;
	healthEventId: string | null;
	documentEventId: string | null; // the health event its document is attached to
};

const petColumns = {
	id: schema.companions.id,
	name: schema.companions.name,
	isActive: schema.companions.isActive
};
const petOrder = [asc(schema.companions.name), asc(schema.companions.id)];

function groupBy<T, V>(rows: T[], key: (row: T) => string, value: (row: T) => V): Map<string, V[]> {
	const groups = new Map<string, V[]>();
	for (const row of rows) {
		const group = groups.get(key(row));
		if (group) group.push(value(row));
		else groups.set(key(row), [value(row)]);
	}
	return groups;
}

const petOf = ({ id, name, isActive }: SpendingPet): SpendingPet => ({ id, name, isActive });

/**
 * Expenses with at least one pet, hrefs seen from `companionId`. `where` may
 * use columns of `expenses` and of the joined `documents`.
 */
export async function findExpenses(companionId: string, where?: SQL): Promise<FoundCost[]> {
	const onDocument = eq(schema.documents.id, schema.expenses.documentId);
	// Lines and pets reuse the filter as a subquery, so no list of found ids is bound.
	const ids = db
		.select({ id: schema.expenses.id })
		.from(schema.expenses)
		.leftJoin(schema.documents, onDocument)
		.where(where);

	const rows = await db
		.select({ expense: schema.expenses, documentEventId: schema.documents.healthEventId })
		.from(schema.expenses)
		.leftJoin(schema.documents, onDocument)
		.where(where);
	if (rows.length === 0) return [];
	const lines = await db
		.select({
			expenseId: schema.expenseLines.expenseId,
			category: schema.expenseLines.category,
			amountMinor: schema.expenseLines.amountMinor
		})
		.from(schema.expenseLines)
		.where(inArray(schema.expenseLines.expenseId, ids))
		.orderBy(asc(schema.expenseLines.position));
	const pets = await db
		.select({ expenseId: schema.expenseCompanions.expenseId, ...petColumns })
		.from(schema.expenseCompanions)
		.innerJoin(schema.companions, eq(schema.companions.id, schema.expenseCompanions.companionId))
		.where(inArray(schema.expenseCompanions.expenseId, ids))
		.orderBy(...petOrder);

	const linesById = groupBy(
		lines,
		(l) => l.expenseId,
		(l): SpendingLine => ({ category: l.category, amountMinor: l.amountMinor })
	);
	const petsById = groupBy(pets, (p) => p.expenseId, petOf);

	return rows.flatMap(({ expense, documentEventId }) => {
		const companions = petsById.get(expense.id);
		if (!companions) return [];
		const entry: SpendingEntry = {
			key: `expense:${expense.id}`,
			source: 'expense',
			title: expense.title,
			merchant: expense.merchant,
			date: expense.spentOn,
			createdAt: expense.createdAt.getTime(),
			currency: expense.currency,
			lines: linesById.get(expense.id) ?? [],
			companions,
			href: entryHref(companionId, companions, `spending/${expense.id}`)
		};
		return [
			{
				entry,
				documentId: expense.documentId,
				healthEventId: expense.healthEventId,
				documentEventId
			}
		];
	});
}

/**
 * Supply purchases with a cost and at least one pet, hrefs seen from
 * `companionId`. `where` may use columns of `supplyEvents` and of the joined
 * `documents`.
 */
export async function findPurchases(companionId: string, where?: SQL): Promise<FoundCost[]> {
	const onDocument = eq(schema.documents.id, schema.supplyEvents.documentId);
	const costed = and(
		eq(schema.supplyEvents.type, 'purchase'),
		gt(schema.supplyEvents.costMinor, 0),
		isNotNull(schema.supplyEvents.currency),
		where
	);
	const ids = db
		.select({ id: schema.supplyEvents.id })
		.from(schema.supplyEvents)
		.leftJoin(schema.documents, onDocument)
		.where(costed);
	const supplyIds = db
		.select({ id: schema.supplyEvents.supplyId })
		.from(schema.supplyEvents)
		.leftJoin(schema.documents, onDocument)
		.where(costed);

	const rows = await db
		.select({
			id: schema.supplyEvents.id,
			supplyId: schema.supplyEvents.supplyId,
			at: schema.supplyEvents.at,
			costMinor: schema.supplyEvents.costMinor,
			currency: schema.supplyEvents.currency,
			merchant: schema.supplyEvents.merchant,
			documentId: schema.supplyEvents.documentId,
			documentEventId: schema.documents.healthEventId,
			name: schema.supplies.name,
			category: schema.supplies.category
		})
		.from(schema.supplyEvents)
		.innerJoin(schema.supplies, eq(schema.supplies.id, schema.supplyEvents.supplyId))
		.leftJoin(schema.documents, onDocument)
		.where(costed);
	if (rows.length === 0) return [];
	// The pets it was bought for.
	const pets = await db
		.select({ eventId: schema.supplyPurchaseCompanions.eventId, ...petColumns })
		.from(schema.supplyPurchaseCompanions)
		.innerJoin(
			schema.companions,
			eq(schema.companions.id, schema.supplyPurchaseCompanions.companionId)
		)
		.where(inArray(schema.supplyPurchaseCompanions.eventId, ids))
		.orderBy(...petOrder);
	// The pets the supply is linked to now, which decide where it can open.
	const linked = await db
		.select({ supplyId: schema.supplyCompanions.supplyId, ...petColumns })
		.from(schema.supplyCompanions)
		.innerJoin(schema.companions, eq(schema.companions.id, schema.supplyCompanions.companionId))
		.where(inArray(schema.supplyCompanions.supplyId, supplyIds))
		.orderBy(...petOrder);

	const petsById = groupBy(pets, (p) => p.eventId, petOf);
	const linkedById = groupBy(linked, (p) => p.supplyId, petOf);

	return rows.flatMap((row) => {
		const companions = petsById.get(row.id);
		if (!companions) return [];
		const openable = (linkedById.get(row.supplyId) ?? []).filter(
			(c) => c.id === companionId || c.isActive
		);
		const entry: SpendingEntry = {
			key: `supply:${row.id}`,
			source: 'supply',
			title: row.name,
			merchant: row.merchant,
			date: localDateISO(row.at),
			createdAt: row.at.getTime(),
			currency: row.currency!,
			lines: [{ category: row.category, amountMinor: row.costMinor! }],
			companions,
			href: entryHref(companionId, openable, `supplies/${row.supplyId}`)
		};
		return [
			{
				entry,
				documentId: row.documentId,
				healthEventId: null,
				documentEventId: row.documentEventId
			}
		];
	});
}

export async function loadSpendingEntries(opts: {
	companionId: string;
	allPets: boolean;
}): Promise<SpendingEntry[]> {
	const { companionId, allPets } = opts;
	// Subqueries, not joins: a shared entry keeps all its pets, which the split needs.
	const expenseWhere = allPets
		? undefined
		: inArray(
				schema.expenses.id,
				db
					.select({ id: schema.expenseCompanions.expenseId })
					.from(schema.expenseCompanions)
					.where(eq(schema.expenseCompanions.companionId, companionId))
			);
	const purchaseWhere = allPets
		? undefined
		: inArray(
				schema.supplyEvents.id,
				db
					.select({ id: schema.supplyPurchaseCompanions.eventId })
					.from(schema.supplyPurchaseCompanions)
					.where(eq(schema.supplyPurchaseCompanions.companionId, companionId))
			);
	const expenses = await findExpenses(companionId, expenseWhere);
	const purchases = await findPurchases(companionId, purchaseWhere);
	return [...expenses, ...purchases].map((found) => found.entry);
}

/** More than one pet exists, archived included. */
export async function hasSeveralPets(): Promise<boolean> {
	const rows = await db.select({ id: schema.companions.id }).from(schema.companions).limit(2);
	return rows.length > 1;
}
