import { redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { localDateISO } from '#lib/date.js';
import { getAppSettings } from '#lib/server/app-settings.js';
import { companionOptions } from '#lib/server/companion-options.js';
import {
	createExpenseAction,
	linkedExpenseValues,
	repeatedExpenseValues
} from '#lib/server/expense-actions.js';
import { getExpense, listMerchants } from '#lib/server/expenses.js';
import { relatedCosts } from '#lib/server/recorded-costs.js';

export const load: PageServerLoad = async ({ params, locals, parent, url }) => {
	if (!locals.user) redirect(302, '/auth/login');
	if (locals.user.role === 'caretaker') redirect(302, '/care');
	const { companion } = await parent();
	// An archived pet's spending is read-only.
	if (!companion.isActive) redirect(303, `/${params.companionId}/spending`);
	// "Log again" starts from an earlier expense.
	const copyId = url.searchParams.get('copy');
	const [companions, { currency }, merchants, copied] = await Promise.all([
		companionOptions(),
		getAppSettings(),
		listMerchants(),
		copyId ? getExpense(params.companionId, copyId) : null
	]);
	const today = localDateISO();
	// A copy takes no link, not even when the expense to copy isn't found.
	const { values, document, healthEvent } = await linkedExpenseValues(
		copyId ? new URLSearchParams() : url.searchParams,
		today,
		params.companionId
	);
	return {
		companion,
		companions,
		currency,
		merchants,
		today,
		copiedId: copied?.id ?? null,
		values: copied ? repeatedExpenseValues(copied, today, currency) : values,
		document,
		healthEvent,
		recordedCosts: await relatedCosts(params.companionId, {
			documentId: document?.id ?? null,
			healthEventId: healthEvent?.id ?? null
		})
	};
};

export const actions: Actions = { create: createExpenseAction };
