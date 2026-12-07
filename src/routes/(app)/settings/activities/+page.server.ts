import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import {
	archiveCustomActivity,
	createCustomActivity,
	listManagedCustomActivities,
	parseCustomActivityForm,
	unarchiveCustomActivity,
	updateCustomActivity,
	type CustomActivityFormError
} from '#lib/server/custom-activities.js';
import { t } from '#lib/i18n/index.js';
import type { MessageKey } from '#lib/i18n/index.js';

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user) redirect(302, '/auth/login');
	if (locals.user.role === 'caretaker') redirect(302, '/care');
	return { managedActivities: await listManagedCustomActivities() };
};

type ErrorCode = CustomActivityFormError | 'duplicate' | 'notFound';

function errorMessage(locale: Parameters<typeof t>[0], code: ErrorCode): string {
	return t(locale, `activities.error.${code}` as MessageKey);
}

function idOf(data: FormData): string {
	const id = data.get('id');
	return typeof id === 'string' ? id : '';
}

export const actions: Actions = {
	create: async ({ request, locals }) => {
		if (!locals.user) redirect(302, '/auth/login');
		const parsed = parseCustomActivityForm(await request.formData());
		if (!parsed.ok) {
			return fail(400, { activityError: errorMessage(locals.locale, parsed.error), editId: 'new' });
		}
		const result = await createCustomActivity(locals.user.id, parsed.value);
		if (!result.ok) {
			return fail(400, { activityError: errorMessage(locals.locale, result.error), editId: 'new' });
		}
		return { activitySaved: true };
	},

	update: async ({ request, locals }) => {
		if (!locals.user) redirect(302, '/auth/login');
		const data = await request.formData();
		const id = idOf(data);
		const parsed = parseCustomActivityForm(data);
		if (!parsed.ok) {
			return fail(400, { activityError: errorMessage(locals.locale, parsed.error), editId: id });
		}
		const result = await updateCustomActivity(id, parsed.value);
		if (!result.ok) {
			return fail(400, { activityError: errorMessage(locals.locale, result.error), editId: id });
		}
		return { activitySaved: true };
	},

	archive: async ({ request, locals }) => {
		if (!locals.user) redirect(302, '/auth/login');
		const result = await archiveCustomActivity(idOf(await request.formData()));
		if (!result.ok) {
			return fail(404, { activityError: errorMessage(locals.locale, result.error), editId: null });
		}
		return { activitySaved: true };
	},

	unarchive: async ({ request, locals }) => {
		if (!locals.user) redirect(302, '/auth/login');
		const id = idOf(await request.formData());
		const result = await unarchiveCustomActivity(id);
		if (!result.ok) {
			return fail(400, { activityError: errorMessage(locals.locale, result.error), editId: null });
		}
		return { activitySaved: true };
	}
};
