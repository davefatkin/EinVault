import { error, fail, redirect, type Action, type RequestEvent } from '@sveltejs/kit';
import { and, eq, ne } from 'drizzle-orm';
import { t, type MessageKey } from '#lib/i18n/index.js';
import { expenseCategoryLabel } from '#lib/i18n/labels.js';
import { getAppSettings } from '#lib/server/app-settings.js';
import {
	companionOptions,
	companionsError,
	homeCompanion,
	type CompanionOption
} from '#lib/server/companion-options.js';
import { db, schema } from '#lib/server/db/index.js';
import type { Tx } from '#lib/server/db/tx.js';
import {
	deleteExpense,
	getExpense,
	insertExpense,
	linkError,
	parseExpenseForm,
	updateExpense,
	type ExpenseDetail,
	type ExpenseInput,
	type ExpenseLinks
} from '#lib/server/expenses.js';
import { ownerOnly } from '#lib/server/medication-actions.js';
import {
	commitWithReceipt,
	insertReceipt,
	receiptTitle,
	SaveRefused,
	stageReceipt
} from '#lib/server/receipts.js';
import { localDateISO } from '#lib/date.js';
import { moneyInput } from '#lib/money.js';
import { MAX_EXPENSE_TITLE_LEN, type ExpenseFormValues } from '#lib/spending.js';

type Locals = RequestEvent['locals'];

/** The expense for a page load, or a 404 unless it exists and includes this pet. */
export async function requireExpense(
	locals: Locals,
	companionId: string,
	id: string
): Promise<ExpenseDetail> {
	const expense = await getExpense(companionId, id);
	if (!expense) error(404, t(locals.locale, 'error.expenseNotFound'));
	return expense;
}

/** What was typed, so a failed save re-renders the form with it. */
function expenseFormValues(data: FormData): ExpenseFormValues {
	const field = (name: string) => String(data.get(name) ?? '');
	const categories = data.getAll('category').map(String);
	return {
		lines: data
			.getAll('amount')
			.map((amount, i) => ({ amount: String(amount), category: categories[i] ?? '' })),
		date: field('date'),
		title: field('title'),
		merchant: field('merchant'),
		note: field('note'),
		companionIds: data.getAll('companionIds').map(String),
		documentId: field('documentId'),
		healthEventId: field('healthEventId')
	};
}

export function blankExpenseValues(today: string, companionId: string): ExpenseFormValues {
	return {
		lines: [{ amount: '', category: '' }],
		date: today,
		title: '',
		merchant: '',
		note: '',
		companionIds: [companionId],
		documentId: '',
		healthEventId: ''
	};
}

type LinkedRecord = { id: string; title: string };

/**
 * The start of an expense opened from a document or a health event, which
 * `query` names by id. Only this pet's records count, and incidents don't;
 * without one the form starts blank.
 */
export async function linkedExpenseValues(
	query: URLSearchParams,
	today: string,
	companionId: string
): Promise<{
	values: ExpenseFormValues;
	document: LinkedRecord | null;
	healthEvent: LinkedRecord | null;
}> {
	const blank = blankExpenseValues(today, companionId);
	const start = (title: string, date: string) => ({
		...blank,
		title: title.slice(0, MAX_EXPENSE_TITLE_LEN),
		// The form refuses a date after today.
		date: date > today ? today : date
	});

	const documentId = query.get('document');
	if (documentId) {
		const { documents } = schema;
		const document = await db.query.documents.findFirst({
			where: and(eq(documents.id, documentId), eq(documents.companionId, companionId)),
			columns: { id: true, title: true, documentDate: true }
		});
		if (document) {
			const { id, title, documentDate } = document;
			return {
				values: { ...start(title, documentDate ?? today), documentId: id },
				document: { id, title },
				healthEvent: null
			};
		}
	}

	const healthEventId = query.get('healthEvent');
	if (healthEventId) {
		const { healthEvents } = schema;
		const event = await db.query.healthEvents.findFirst({
			where: and(
				eq(healthEvents.id, healthEventId),
				eq(healthEvents.companionId, companionId),
				ne(healthEvents.type, 'incident')
			),
			columns: { id: true, title: true, occurredAt: true }
		});
		if (event) {
			const { id, title, occurredAt } = event;
			return {
				values: {
					...start(title, localDateISO(occurredAt)),
					lines: [{ amount: '', category: 'medical' }],
					healthEventId: id
				},
				document: null,
				healthEvent: { id, title }
			};
		}
	}

	return { values: blank, document: null, healthEvent: null };
}

/** A saved expense as the edit form starts with it. */
export function savedExpenseValues(expense: ExpenseDetail): ExpenseFormValues {
	return {
		lines: expense.lines.map((l) => ({
			amount: moneyInput(l.amountMinor, expense.currency),
			category: l.category
		})),
		date: expense.spentOn,
		title: expense.title ?? '',
		merchant: expense.merchant ?? '',
		note: expense.note ?? '',
		companionIds: expense.companions.map((c) => c.id),
		documentId: expense.document?.id ?? '',
		healthEventId: expense.healthEvent?.id ?? ''
	};
}

/**
 * "Log again": the same title, store, categories and pets, today, without the
 * archived pets, note and links. Amounts in another currency are left blank.
 */
export function repeatedExpenseValues(
	expense: ExpenseDetail,
	today: string,
	currency: string
): ExpenseFormValues {
	const saved = savedExpenseValues(expense);
	return {
		...saved,
		lines:
			expense.currency === currency ? saved.lines : saved.lines.map((l) => ({ ...l, amount: '' })),
		date: today,
		note: '',
		companionIds: expense.companions.filter((c) => c.isActive).map((c) => c.id),
		documentId: '',
		healthEventId: ''
	};
}

/**
 * Shared by create and edit. Fields: those of `parseExpenseForm`, `currency`
 * (what the amounts were typed in), `documentId`, `healthEventId`, and a
 * receipt (`receipt` file or `paperlessId`), which a linked document replaces.
 * Every failure carries the typed values and the currency the form should show.
 */
async function saveExpense(
	{
		request,
		params,
		locals
	}: Pick<RequestEvent, 'request' | 'locals'> & {
		params: { companionId: string };
	},
	p: {
		currency: string;
		options: CompanionOption[];
		/** The expense being edited. */
		before?: ExpenseDetail;
		/** Writes the expense and returns its id. */
		write: (tx: Tx, input: ExpenseInput, links: ExpenseLinks) => string;
	}
) {
	const { currency, options, before } = p;
	const locale = locals.locale;
	const data = await request.formData();
	const echo = { values: expenseFormValues(data), currency };
	const bad = (key: MessageKey, vars?: Record<string, string | number>) =>
		fail(400, { error: t(locale, key, vars), ...echo });

	if (data.get('currency') !== currency) return bad('error.expenseCurrencyChanged');
	const parsed = parseExpenseForm(data, { today: localDateISO(), currency });
	if (!parsed.ok) return bad(parsed.error, parsed.vars);
	const input = parsed.value;
	const refused = companionsError(input.companionIds, options, 'error.expenseNeedsActivePet');
	if (refused) return bad(refused);
	const links: ExpenseLinks = {
		documentId: echo.values.documentId || null,
		healthEventId: echo.values.healthEventId || null
	};

	const home = homeCompanion(params.companionId, input.companionIds, options);
	const staged =
		links.documentId === null
			? await stageReceipt(data, home, locale, 'error.expenseSaveFailed')
			: { receipt: null };
	if ('error' in staged) return fail(staged.status, { error: staged.error, ...echo });
	const { receipt } = staged;

	const result = await commitWithReceipt(receipt, locale, 'error.expenseSaveFailed', echo, (tx) => {
		const problem = linkError(
			tx,
			links,
			input.companionIds,
			before && {
				links: {
					documentId: before.document?.id ?? null,
					healthEventId: before.healthEvent?.id ?? null
				},
				companionIds: before.companions.map((c) => c.id)
			}
		);
		if (problem) throw new SaveRefused(400, problem);
		if (!receipt) return p.write(tx, input, links);
		const documentId = insertReceipt(tx, receipt, {
			title: receiptTitle(
				locale,
				input.title ?? expenseCategoryLabel(locale, input.lines[0].category)
			),
			date: input.spentOn,
			uploadedBy: locals.user!.id
		});
		if (documentId === 'capReached') return 'capReached';
		return p.write(tx, input, { ...links, documentId });
	});
	if (!result.ok) return result.failure;
	redirect(303, `/${home}/spending/${result.value}`);
}

export const createExpenseAction: Action<{ companionId: string }> = async (event) => {
	const { params, locals } = event;
	const denied = await ownerOnly(locals, params.companionId);
	if (denied) return denied;
	const { currency } = await getAppSettings();
	return saveExpense(event, {
		currency,
		options: await companionOptions(),
		write: (tx, input, links) =>
			insertExpense(tx, input, { ...links, currency, createdBy: locals.user!.id })
	});
};

/** The expense's own currency stays, whatever the household uses now. */
export const updateExpenseAction: Action<{ companionId: string; id: string }> = async (event) => {
	const { params, locals } = event;
	const denied = await ownerOnly(locals, params.companionId);
	if (denied) return denied;
	const before = await getExpense(params.companionId, params.id);
	if (!before) return fail(404, { error: t(locals.locale, 'error.expenseNotFound') });
	return saveExpense(event, {
		currency: before.currency,
		options: await companionOptions(before.companions.map((c) => c.id)),
		before,
		write: (tx, input, links) => {
			// Deleted by someone else since it was read above.
			if (!updateExpense(tx, before.id, input, links))
				throw new SaveRefused(404, 'error.expenseNotFound');
			return before.id;
		}
	});
};

export const deleteExpenseAction: Action<{ companionId: string; id: string }> = async ({
	params,
	locals
}) => {
	const denied = await ownerOnly(locals, params.companionId);
	if (denied) return denied;
	if (!(await getExpense(params.companionId, params.id)) || !(await deleteExpense(params.id)))
		return fail(404, { error: t(locals.locale, 'error.expenseNotFound') });
	redirect(303, `/${params.companionId}/spending`);
};
