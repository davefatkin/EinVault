import { redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { deleteExpenseAction, requireExpense } from '#lib/server/expense-actions.js';
import { relatedCosts } from '#lib/server/recorded-costs.js';
import { hasSeveralPets } from '#lib/server/spending.js';
import { petShare } from '#lib/spending.js';

export const load: PageServerLoad = async ({ params, locals, parent }) => {
	if (!locals.user) redirect(302, '/auth/login');
	if (locals.user.role === 'caretaker') redirect(302, '/care');
	const { companion } = await parent();
	const expense = await requireExpense(locals, params.companionId, params.id);
	const petIds = expense.companions.map((c) => c.id);
	return {
		companion,
		expense,
		shareMinor: petShare(expense.lines, petIds, params.companionId),
		totalMinor: expense.lines.reduce((sum, l) => sum + l.amountMinor, 0),
		severalPets: await hasSeveralPets(),
		otherCosts: await relatedCosts(
			params.companionId,
			{
				documentId: expense.document?.id ?? null,
				healthEventId: expense.healthEvent?.id ?? null
			},
			expense.id
		)
	};
};

export const actions: Actions = { delete: deleteExpenseAction };
