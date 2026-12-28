import { eq, inArray, or, sql, type AnyColumn } from 'drizzle-orm';
import { db, schema } from '#lib/server/db/index.js';
import { findExpenses, findPurchases, type FoundCost } from '#lib/server/spending.js';
import type { ExpenseLinks } from '#lib/server/expenses.js';
import type { ExpenseCategory } from '#lib/activityTypes.js';

export type RecordedCost = {
	key: string;
	source: 'expense' | 'supply';
	title: string | null;
	categories: ExpenseCategory[];
	amountMinor: number; // full amount
	currency: string;
	href: string | null;
};

/** `column IN ids`, with the list bound as one parameter whatever its length. */
function among(column: AnyColumn, ids: string[]) {
	return inArray(column, sql`(select value from json_each(${JSON.stringify(ids)}))`);
}

/** Costs on any of these documents or health events, each once, oldest first. */
async function find(
	companionId: string,
	documentIds: string[],
	eventIds: string[]
): Promise<FoundCost[]> {
	const onDocument = among(schema.documents.healthEventId, eventIds);
	const expenses = await findExpenses(
		companionId,
		or(
			among(schema.expenses.documentId, documentIds),
			among(schema.expenses.healthEventId, eventIds),
			onDocument
		)
	);
	const purchases = await findPurchases(
		companionId,
		or(among(schema.supplyEvents.documentId, documentIds), onDocument)
	);
	return [...expenses, ...purchases].sort(
		({ entry: x }, { entry: y }) =>
			x.date.localeCompare(y.date) || x.createdAt - y.createdAt || x.key.localeCompare(y.key)
	);
}

function recorded({ entry }: FoundCost): RecordedCost {
	return {
		key: entry.key,
		source: entry.source,
		title: entry.title,
		categories: entry.lines.map((l) => l.category),
		amountMinor: entry.lines.reduce((sum, l) => sum + l.amountMinor, 0),
		currency: entry.currency,
		href: entry.href
	};
}

/** `idsOf` names the requested ids a cost is listed under. */
function byId(
	found: FoundCost[],
	ids: string[],
	idsOf: (cost: FoundCost) => (string | null)[]
): Record<string, RecordedCost[]> {
	const wanted = new Set(ids);
	const result: Record<string, RecordedCost[]> = {};
	for (const cost of found) {
		for (const id of new Set(idsOf(cost))) {
			if (id !== null && wanted.has(id)) (result[id] ??= []).push(recorded(cost));
		}
	}
	return result;
}

export async function costsOnDocuments(
	companionId: string,
	documentIds: string[]
): Promise<Record<string, RecordedCost[]>> {
	if (documentIds.length === 0) return {};
	const found = await find(companionId, documentIds, []);
	return byId(found, documentIds, (c) => [c.documentId]);
}

export async function costsOnHealthEvents(
	companionId: string,
	eventIds: string[]
): Promise<Record<string, RecordedCost[]>> {
	if (eventIds.length === 0) return {};
	const found = await find(companionId, [], eventIds);
	return byId(found, eventIds, (c) => [c.healthEventId, c.documentEventId]);
}

/** The notice: a document's own costs plus everything on its health event, or the event's costs. */
export async function relatedCosts(
	companionId: string,
	links: ExpenseLinks,
	excludeExpenseId?: string
): Promise<RecordedCost[]> {
	const { documentId, healthEventId } = links;
	if (documentId === null && healthEventId === null) return [];
	const eventIds = healthEventId === null ? [] : [healthEventId];
	if (documentId !== null) {
		const [document] = await db
			.select({ healthEventId: schema.documents.healthEventId })
			.from(schema.documents)
			.where(eq(schema.documents.id, documentId));
		if (document?.healthEventId) eventIds.push(document.healthEventId);
	}
	const found = await find(companionId, documentId === null ? [] : [documentId], eventIds);
	return found.filter((c) => c.entry.key !== `expense:${excludeExpenseId}`).map(recorded);
}
