import { error, fail } from '@sveltejs/kit';
import type { PageServerLoad, Actions } from './$types';
import { t } from '#lib/i18n/index.js';
import { db, schema } from '#lib/server/db/index.js';
import { eq, and } from 'drizzle-orm';
import { exceedsLen, parseMood } from '#lib/server/validation.js';
import { MAX_JOURNAL_BODY_LEN } from '#lib/textLimits.js';
import { getShiftStatus } from '#lib/server/shifts.js';
import { localDateISO } from '#lib/date.js';
import { upsertJournalEntry } from '#lib/server/journal.js';
import { MEDIA_ITEM_COLUMNS, WITH_LOGGER } from '#lib/server/media-columns.js';
import { MAX_DAILY_MEDIA, UPLOAD_MAX_MB, VIDEO_MAX_MB } from '#lib/server/env.js';
import { toMediaItem } from '#lib/media.js';

export const load: PageServerLoad = async ({ params, parent, locals }) => {
	const { companions, isOnShift } = await parent();
	if (!companions.find((c) => c.id === params.companionId)) {
		error(403, t(locals.locale, 'error.notAssignedToCompanion'));
	}

	const companion = await db.query.companions.findFirst({
		where: eq(schema.companions.id, params.companionId)
	});
	if (!companion) error(404, t(locals.locale, 'error.companionNotFound'));

	const today = localDateISO();

	if (!isOnShift) {
		return {
			companion,
			todayEntry: null,
			photos: [],
			today,
			maxDailyMedia: MAX_DAILY_MEDIA,
			uploadMaxMb: UPLOAD_MAX_MB,
			videoMaxMb: VIDEO_MAX_MB
		};
	}

	const todayEntry = await db.query.journalEntries.findFirst({
		where: and(
			eq(schema.journalEntries.companionId, params.companionId),
			eq(schema.journalEntries.date, today)
		),
		with: {
			logger: { columns: { displayName: true } },
			updater: { columns: { displayName: true } }
		}
	});

	// Only the fields the UI needs: no storage keys or transcode bookkeeping.
	const media = todayEntry
		? await db.query.media.findMany({
				where: eq(schema.media.entryId, todayEntry.id),
				orderBy: (p, { asc }) => [asc(p.createdAt)],
				columns: MEDIA_ITEM_COLUMNS,
				with: WITH_LOGGER
			})
		: [];

	return {
		companion,
		todayEntry: todayEntry ?? null,
		photos: media.map(toMediaItem),
		today,
		maxDailyMedia: MAX_DAILY_MEDIA,
		uploadMaxMb: UPLOAD_MAX_MB,
		videoMaxMb: VIDEO_MAX_MB
	};
};

export const actions: Actions = {
	save: async ({ params, request, locals }) => {
		if (!locals.user) return fail(401, { error: t(locals.locale, 'error.unauthorized') });
		const { isOnShift } = await getShiftStatus(locals.user.id);
		if (!isOnShift) return fail(403, { error: t(locals.locale, 'error.noActiveShift') });

		// Verify caretaker is assigned to this companion
		const assigned = await db.query.companionCaretakers.findFirst({
			where: and(
				eq(schema.companionCaretakers.userId, locals.user.id),
				eq(schema.companionCaretakers.companionId, params.companionId)
			)
		});
		if (!assigned) return fail(403, { error: t(locals.locale, 'error.notAssignedToCompanion') });

		const today = localDateISO();
		const data = await request.formData();
		const body = String(data.get('body') ?? '');
		if (exceedsLen(body, MAX_JOURNAL_BODY_LEN))
			return fail(400, {
				error: t(locals.locale, 'error.journalTooLong', { max: MAX_JOURNAL_BODY_LEN })
			});
		const moodValue = parseMood(data.get('mood') as string | null);

		await upsertJournalEntry(params.companionId, today, body, moodValue, locals.user.id);

		return { success: true };
	}
};
