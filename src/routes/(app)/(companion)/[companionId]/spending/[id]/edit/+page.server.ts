import { redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { localDateISO } from '#lib/date.js';
import { companionOptions } from '#lib/server/companion-options.js';
import {
	requireExpense,
	savedExpenseValues,
	updateExpenseAction
} from '#lib/server/expense-actions.js';
import { listMerchants } from '#lib/server/expenses.js';

export const load: PageServerLoad = async ({ params, locals, parent }) => {
	if (!locals.user) redirect(302, '/auth/login');
	if (locals.user.role === 'caretaker') redirect(302, '/care');
	const { companion } = await parent();
	const expense = await requireExpense(locals, params.companionId, params.id);
	// An archived pet's spending is read-only.
	if (!companion.isActive) redirect(303, `/${params.companionId}/spending/${params.id}`);
	const [companions, merchants] = await Promise.all([
		companionOptions(expense.companions.map((c) => c.id)),
		listMerchants()
	]);
	return {
		companion,
		companions,
		merchants,
		expense,
		values: savedExpenseValues(expense),
		today: localDateISO()
	};
};

export const actions: Actions = { update: updateExpenseAction };
