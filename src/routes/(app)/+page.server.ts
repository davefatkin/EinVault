import { fail, redirect } from '@sveltejs/kit';
import type { PageServerLoad, Actions } from './$types';
import { db, schema } from '#lib/server/db/index.js';
import { and, eq, gte, inArray, isNull, lte } from 'drizzle-orm';
import { celebrationBanner, CELEBRATION_COOKIE } from '#lib/celebrations.js';
import { completeReminder, skipReminder } from '#lib/server/reminders.js';
import { t } from '#lib/i18n/index.js';
import { reminderLogEventUrl } from '#lib/health.js';
import {
	parseDailyEventType,
	parseDurationMinutes,
	parseLoggedAt,
	parseIdArray,
	exceedsLen
} from '#lib/server/validation.js';
import { MAX_NOTE_LEN } from '#lib/server/env.js';
import { logDailyEvent } from '#lib/server/daily-events.js';
import { listQuickLogButtons } from '#lib/server/quick-logs.js';
import { handleQuickLogExecute, handleQuickLogUndo } from '#lib/server/quick-log-actions.js';
import { failCareError } from '#lib/server/care-errors.js';
import { getGettingStartedView } from '#lib/server/getting-started.js';
import { CUSTOM_ACTIVITY_COLUMNS } from '#lib/server/custom-activities.js';

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const RECENT_EVENT_LIMIT = 30;

export const load: PageServerLoad = async ({ locals, parent, cookies }) => {
	if (!locals.user) redirect(302, '/auth/login');

	const { companions, today } = await parent();

	// 0 companions → fall through to the dashboard's first-run welcome (SP7).
	if (companions.length === 1) redirect(302, `/${companions[0].id}`);

	const now = new Date();
	const in7d = new Date(now.getTime() + SEVEN_DAYS_MS);
	const ago7d = new Date(now.getTime() - SEVEN_DAYS_MS);
	const ids = companions.map((c) => c.id);

	const [upcomingReminders, recentDaily, recentHealth, todayJournal] = await Promise.all([
		db.query.reminders.findMany({
			where: and(
				inArray(schema.reminders.companionId, ids),
				isNull(schema.reminders.completedAt),
				lte(schema.reminders.dueAt, in7d)
			),
			orderBy: (r, { asc }) => [asc(r.dueAt)],
			with: {
				logger: { columns: { displayName: true } },
				// A dose reminder says what Done does to the supply.
				medication: {
					columns: { id: true, name: true, doseUnits: true },
					with: { supply: { columns: { name: true, kind: true, unit: true } } }
				}
			}
		}),
		db.query.dailyEvents.findMany({
			where: and(
				inArray(schema.dailyEvents.companionId, ids),
				gte(schema.dailyEvents.loggedAt, ago7d)
			),
			orderBy: (d, { desc }) => [desc(d.loggedAt), desc(d.createdAt)],
			limit: RECENT_EVENT_LIMIT,
			with: {
				logger: { columns: { displayName: true } },
				customActivity: { columns: CUSTOM_ACTIVITY_COLUMNS }
			}
		}),
		db.query.healthEvents.findMany({
			where: and(
				inArray(schema.healthEvents.companionId, ids),
				gte(schema.healthEvents.occurredAt, ago7d)
			),
			orderBy: (h, { desc }) => [desc(h.occurredAt)],
			limit: RECENT_EVENT_LIMIT,
			with: { logger: { columns: { displayName: true } } }
		}),
		db.query.journalEntries.findMany({
			where: and(
				inArray(schema.journalEntries.companionId, ids),
				eq(schema.journalEntries.date, today)
			),
			with: { logger: { columns: { displayName: true } } }
		})
	]);

	const todayJournalByCompanion = Object.fromEntries(todayJournal.map((j) => [j.companionId, j]));

	const quickLogButtons = await listQuickLogButtons({
		id: locals.user.id,
		role: locals.user.role
	});

	const celebrations = celebrationBanner(companions, today, cookies.get(CELEBRATION_COOKIE));

	// Not on the zero-pet welcome: every step needs a pet, and loading marks the card as seen.
	const gettingStarted =
		companions.length > 0 ? await getGettingStartedView(locals.user, today) : null;

	return {
		celebrations,
		gettingStarted,
		upcomingReminders,
		recentDaily,
		recentHealth,
		todayJournalByCompanion,
		quickLogButtons
	};
};

export const actions: Actions = {
	complete: async ({ request, locals }) => {
		if (!locals.user) return fail(401, { error: t(locals.locale, 'error.unauthorized') });
		if (locals.user.role === 'caretaker')
			return fail(403, { error: t(locals.locale, 'error.forbidden') });

		const data = await request.formData();
		const id = String(data.get('id') ?? '');
		const andEvent = data.get('andEvent') === '1';

		const reminder = await db.query.reminders.findFirst({
			where: eq(schema.reminders.id, id)
		});
		if (!reminder) return fail(404, { error: t(locals.locale, 'error.reminderNotFound') });

		const companion = await db.query.companions.findFirst({
			where: and(
				eq(schema.companions.id, reminder.companionId),
				eq(schema.companions.isActive, true)
			)
		});
		if (!companion) return fail(404, { error: t(locals.locale, 'error.reminderNotFound') });

		completeReminder(reminder, locals.user.id);

		const logEventUrl = andEvent ? reminderLogEventUrl(reminder) : null;
		if (logEventUrl) redirect(303, logEventUrl);

		return { completeSuccess: true };
	},

	skip: async ({ request, locals }) => {
		if (!locals.user) return fail(401, { error: t(locals.locale, 'error.unauthorized') });
		if (locals.user.role === 'caretaker')
			return fail(403, { error: t(locals.locale, 'error.forbidden') });

		const data = await request.formData();
		const id = String(data.get('id') ?? '');

		const reminder = await db.query.reminders.findFirst({
			where: eq(schema.reminders.id, id)
		});
		if (!reminder) return fail(404, { error: t(locals.locale, 'error.reminderNotFound') });

		const companion = await db.query.companions.findFirst({
			where: and(
				eq(schema.companions.id, reminder.companionId),
				eq(schema.companions.isActive, true)
			)
		});
		if (!companion) return fail(404, { error: t(locals.locale, 'error.reminderNotFound') });

		if (!reminder.isRecurring)
			return fail(400, { error: t(locals.locale, 'error.cannotSkipNonRecurring') });

		skipReminder(reminder, locals.user.id);

		return { skipSuccess: true };
	},

	quickLog: async ({ request, locals }) => {
		if (!locals.user) return fail(401, { error: t(locals.locale, 'error.unauthorized') });
		if (locals.user.role === 'caretaker')
			return fail(403, { error: t(locals.locale, 'error.forbidden') });

		const data = await request.formData();
		const type = parseDailyEventType(String(data.get('type') ?? ''));
		const rawNotes = String(data.get('notes') ?? '');
		if (exceedsLen(rawNotes, MAX_NOTE_LEN))
			return fail(400, { error: t(locals.locale, 'error.noteTooLong', { max: MAX_NOTE_LEN }) });
		const notes = rawNotes.trim() || null;
		const durationMinutes = parseDurationMinutes(data.get('durationMinutes'));
		const loggedAt = parseLoggedAt(data.get('loggedAt')) ?? new Date();
		const subtypes = data.getAll('subtypes').map(String);
		const customActivityId = String(data.get('customActivityId') ?? '').trim() || null;

		if (!type) return fail(400, { error: t(locals.locale, 'error.typeRequired') });

		const companionIds = parseIdArray(data.getAll('companionIds'));
		if (companionIds.length === 0)
			return fail(400, { error: t(locals.locale, 'page.log.selectAtLeastOne') });

		const result = await logDailyEvent(
			{ id: locals.user.id, role: locals.user.role },
			companionIds,
			{ type, notes, durationMinutes, loggedAt, subtypes, customActivityId }
		);
		if (!result.ok) return failCareError(result.code, locals.locale, 'error');

		return { success: true };
	},

	executeQuickLog: async ({ request, locals }) => {
		if (!locals.user) return fail(401, { error: t(locals.locale, 'error.unauthorized') });
		return handleQuickLogExecute(locals.user, request, locals.locale);
	},

	undoQuickLog: async ({ request, locals }) => {
		if (!locals.user) return fail(401, { error: t(locals.locale, 'error.unauthorized') });
		return handleQuickLogUndo(locals.user, request, locals.locale);
	}
};
