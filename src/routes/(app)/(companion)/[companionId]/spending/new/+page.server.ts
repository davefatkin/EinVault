import { redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { localDateISO } from '#lib/date.js';
import { getAppSettings } from '#lib/server/app-settings.js';
import { companionOptions } from '#lib/server/companion-options.js';
import {
	blankExpenseValues,
	createExpenseAction,
	repeatedExpenseValues
} from '#lib/server/expense-actions.js';
import { getExpense, listMerchants } from '#lib/server/expenses.js';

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
	return {
		companion,
		companions,
		currency,
		merchants,
		today,
		copiedId: copied?.id ?? null,
		values: copied
			? repeatedExpenseValues(copied, today, currency)
			: blankExpenseValues(today, params.companionId)
	};
};

export const actions: Actions = { create: createExpenseAction };
