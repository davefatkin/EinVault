import { fail } from '@sveltejs/kit';
import type { Actions } from '@sveltejs/kit';
import { t } from '#lib/i18n/index.js';
import type { Locale } from '#lib/i18n/index.js';
import { failCareError } from '#lib/server/care-errors.js';
import {
	parseActivityChoice,
	parseDurationMinutes,
	parseIdArray,
	parseShortName,
	exceedsLen,
	type UserRole
} from '#lib/server/validation.js';
import type { QuickLogItemInput, QuickLogRun } from '#lib/quickLogItems.js';
import { undoQuickLogRun } from '#lib/server/undo.js';
import { MAX_NOTE_LEN } from '#lib/server/env.js';
import {
	createQuickLog,
	updateQuickLog,
	deleteQuickLog,
	setQuickLogEnabled,
	moveQuickLog,
	shareQuickLog,
	executeQuickLog,
	QuickLogItemsError,
	type QuickLogInput
} from '#lib/server/quick-logs.js';

// Shared form-action bodies (account.ts pattern): the (app) settings route and
// the caretaker /care/settings twin both delegate here so behavior can't drift.

type ActionUser = { id: string; role: UserRole };

const MAX_ITEMS = 20;

// Items arrive as indexed fields (`items[i].kind`, `.type`, `.subtypes`,
// repeated, `.durationMinutes`, `.note`, `.medicationId`) in submit order.
function parseItems(
	data: FormData,
	locale: Locale
): { items: QuickLogItemInput[] } | { error: ReturnType<typeof fail> } {
	const indexes = new Set<number>();
	for (const key of data.keys()) {
		const m = /^items\[(\d+)\]\./.exec(key);
		if (m) indexes.add(Number(m[1]));
	}
	if (indexes.size > MAX_ITEMS) {
		return { error: fail(400, { quickLogError: t(locale, 'quickLog.error.tooManyItems') }) };
	}
	const items: QuickLogItemInput[] = [];
	for (const i of [...indexes].sort((a, b) => a - b)) {
		const field = (name: string) => data.get(`items[${i}].${name}`);
		if (String(field('kind') ?? '') === 'dose') {
			const medicationId = String(field('medicationId') ?? '').trim();
			if (!medicationId) continue;
			if (items.some((x) => x.kind === 'dose' && x.medicationId === medicationId)) {
				return { error: fail(400, { quickLogError: t(locale, 'quickLog.error.duplicateDose') }) };
			}
			items.push({ kind: 'dose', medicationId });
			continue;
		}
		const rawType = String(field('type') ?? '');
		const choice = parseActivityChoice(rawType);
		if (!choice) {
			const key = rawType.startsWith('custom:')
				? 'quickLog.error.invalidActivity'
				: 'error.typeRequired';
			return { error: fail(400, { quickLogError: t(locale, key) }) };
		}
		const note = parseItemNote(field('note'), locale);
		if ('error' in note) return note;
		items.push({
			kind: 'activity',
			type: choice.type,
			customActivityId: choice.customActivityId,
			subtypes: data.getAll(`items[${i}].subtypes`).map(String),
			durationMinutes: parseDurationMinutes(field('durationMinutes')),
			note: note.value
		});
	}
	if (!items.some((i) => i.kind === 'activity')) {
		return { error: fail(400, { quickLogError: t(locale, 'quickLog.error.needsActivity') }) };
	}
	return { items };
}

function parseItemNote(
	raw: string | File | null,
	locale: Locale
): { value: string | null } | { error: ReturnType<typeof fail> } {
	const text = String(raw ?? '');
	if (exceedsLen(text, MAX_NOTE_LEN)) {
		return {
			error: fail(400, { quickLogError: t(locale, 'error.noteTooLong', { max: MAX_NOTE_LEN }) })
		};
	}
	return { value: text.trim() || null };
}

function parseQuickLogForm(
	data: FormData,
	locale: Locale
): { input: QuickLogInput } | { error: ReturnType<typeof fail> } {
	const name = parseShortName(data.get('name'));
	if (!name) return { error: fail(400, { quickLogError: t(locale, 'error.nameRequired') }) };

	const parsedItems = parseItems(data, locale);
	if ('error' in parsedItems) return parsedItems;

	const companionIds = parseIdArray(data.getAll('companionIds').map(String));
	if (companionIds.length === 0) {
		return { error: fail(400, { quickLogError: t(locale, 'error.noCompanionsSelected') }) };
	}

	return {
		input: {
			name,
			items: parsedItems.items,
			isEnabled: data.get('isEnabled') !== 'false',
			companionIds
		}
	};
}

// A save the items check refused, as the form error to show.
function itemsFailure(err: unknown, locale: Locale) {
	if (!(err instanceof QuickLogItemsError)) throw err;
	return fail(400, { quickLogError: t(locale, `quickLog.error.${err.code}`) });
}

export async function handleQuickLogCreate(user: ActionUser, request: Request, locale: Locale) {
	const data = await request.formData();
	const parsed = parseQuickLogForm(data, locale);
	if ('error' in parsed) return parsed.error;
	try {
		await createQuickLog(user, parsed.input);
	} catch (err) {
		return itemsFailure(err, locale);
	}
	return { quickLogSaved: true };
}

export async function handleQuickLogUpdate(user: ActionUser, request: Request, locale: Locale) {
	const data = await request.formData();
	const id = String(data.get('id') ?? '').trim();
	if (!id) return fail(400, { quickLogError: t(locale, 'error.missingId') });
	const parsed = parseQuickLogForm(data, locale);
	if ('error' in parsed) return parsed.error;
	let ok: boolean;
	try {
		ok = await updateQuickLog(user, id, parsed.input);
	} catch (err) {
		return itemsFailure(err, locale);
	}
	if (!ok) return fail(404, { quickLogError: t(locale, 'error.quickLogNotFound') });
	return { quickLogSaved: true };
}

export async function handleQuickLogDelete(user: ActionUser, request: Request, locale: Locale) {
	const data = await request.formData();
	const id = String(data.get('id') ?? '').trim();
	if (!id) return fail(400, { quickLogError: t(locale, 'error.missingId') });
	const ok = await deleteQuickLog(user.id, id);
	if (!ok) return fail(404, { quickLogError: t(locale, 'error.quickLogNotFound') });
	return { quickLogDeleted: true };
}

export async function handleQuickLogToggle(user: ActionUser, request: Request, locale: Locale) {
	const data = await request.formData();
	const id = String(data.get('id') ?? '').trim();
	if (!id) return fail(400, { quickLogError: t(locale, 'error.missingId') });
	const ok = await setQuickLogEnabled(user.id, id, data.get('enabled') === 'true');
	if (!ok) return fail(404, { quickLogError: t(locale, 'error.quickLogNotFound') });
	return { quickLogSaved: true };
}

export async function handleQuickLogMove(user: ActionUser, request: Request, locale: Locale) {
	const data = await request.formData();
	const id = String(data.get('id') ?? '').trim();
	const dir = String(data.get('dir') ?? '');
	if (!id || (dir !== 'up' && dir !== 'down')) {
		return fail(400, { quickLogError: t(locale, 'error.missingId') });
	}
	await moveQuickLog(user.id, id, dir);
	return { quickLogSaved: true };
}

export async function handleQuickLogShare(user: ActionUser, request: Request, locale: Locale) {
	const data = await request.formData();
	const id = String(data.get('id') ?? '').trim();
	if (!id) return fail(400, { quickLogError: t(locale, 'error.missingId') });
	const recipients = parseIdArray(data.getAll('recipientIds').map(String));
	if (recipients.length === 0) {
		return fail(400, { quickLogError: t(locale, 'error.noRecipientsSelected') });
	}
	const copied = await shareQuickLog(user.id, id, recipients);
	if (copied === 0) return fail(404, { quickLogError: t(locale, 'error.quickLogNotFound') });
	return { quickLogShared: copied };
}

export async function handleQuickLogExecute(user: ActionUser, request: Request, locale: Locale) {
	const data = await request.formData();
	const id = String(data.get('quickLogId') ?? '').trim();
	if (!id) return fail(400, { quickLogError: t(locale, 'error.missingId') });

	const companionIds = parseIdArray(data.getAll('companionIds').map(String));
	if (companionIds.length === 0) {
		return fail(400, { quickLogError: t(locale, 'page.log.selectAtLeastOne') });
	}

	const result = await executeQuickLog({
		user,
		quickLogId: id,
		companionIds,
		rememberSelection: data.get('remember') === 'on'
	});
	if (!result.ok) return failCareError(result.code, locale, 'quickLogError');
	return { quickLogExecuted: id, quickLogRun: result.run };
}

const isString = (v: unknown): v is string => typeof v === 'string';
const isRecord = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

// A run as handleQuickLogExecute returned it, posted back by the client.
// Anything not of exactly that shape is refused.
function parseQuickLogRun(raw: string): QuickLogRun | null {
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		return null;
	}
	if (!isRecord(value)) return null;
	const { eventIds, doses, skipped } = value;
	if (!Array.isArray(eventIds) || !eventIds.every(isString)) return null;
	if (!Array.isArray(doses) || !Array.isArray(skipped)) return null;
	const doseOk = (d: unknown) =>
		isRecord(d) &&
		isString(d.doseId) &&
		isString(d.medicationId) &&
		isString(d.companionId) &&
		(d.completedReminderId === null || isString(d.completedReminderId));
	if (!doses.every(doseOk)) return null;
	if (!skipped.every((x) => isRecord(x) && isString(x.itemId) && isString(x.reason))) return null;
	// Undo needs only these; rebuild so nothing else rides along.
	return {
		eventIds,
		doses: (doses as QuickLogRun['doses']).map((d) => ({
			doseId: d.doseId,
			medicationId: d.medicationId,
			companionId: d.companionId,
			completedReminderId: d.completedReminderId
		})),
		skipped: []
	};
}

/**
 * Undo a run of a quick log (field `run`, the JSON of the `quickLogRun` the
 * execute returned): the user's own events and doses within the grace period.
 * Repeating it is a success with nothing to do.
 */
export async function handleQuickLogUndo(user: ActionUser, request: Request, locale: Locale) {
	const data = await request.formData();
	const run = parseQuickLogRun(String(data.get('run') ?? ''));
	if (!run) return fail(400, { quickLogError: t(locale, 'error.invalidRequestBody') });
	return { quickLogUndone: (await undoQuickLogRun(user, run)).undone };
}

// Shared quick-logs settings actions. The member (`/settings/quick-logs`) and
// caretaker (`/care/settings/quick-logs`) routes both
// `export { quickLogActions as actions }`, so the 401 guard and wiring live in one place and the twins
// can't drift. The routes keep their own `load` (they surface different
// companion/recipient sets).
export const quickLogActions: Actions = {
	create: ({ request, locals }) =>
		locals.user ? handleQuickLogCreate(locals.user, request, locals.locale) : fail(401),
	update: ({ request, locals }) =>
		locals.user ? handleQuickLogUpdate(locals.user, request, locals.locale) : fail(401),
	delete: ({ request, locals }) =>
		locals.user ? handleQuickLogDelete(locals.user, request, locals.locale) : fail(401),
	toggle: ({ request, locals }) =>
		locals.user ? handleQuickLogToggle(locals.user, request, locals.locale) : fail(401),
	move: ({ request, locals }) =>
		locals.user ? handleQuickLogMove(locals.user, request, locals.locale) : fail(401),
	share: ({ request, locals }) =>
		locals.user ? handleQuickLogShare(locals.user, request, locals.locale) : fail(401)
};
