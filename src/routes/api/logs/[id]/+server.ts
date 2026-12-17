import { error } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { t, type Locale } from '#lib/i18n/index.js';
import { db, schema } from '#lib/server/db/index.js';
import { apiRoute, apiRouteZod } from '#lib/server/auth/api-request.js';
import { listAllowedCompanions } from '#lib/server/companion-scope.js';
import { requireNoteOwnerScope } from '#lib/server/notes-api.js';
import { toApiDailyEvent } from '#lib/server/api-serializers.js';
import { parseLoggedAt, type UserRole } from '#lib/server/validation.js';
import { durationAllowed } from '#lib/customActivities.js';
import { resolveCustomActivityChoice } from '#lib/server/custom-activities.js';
import { LogUpdate } from '#lib/server/openapi/schemas.js';
import { MAX_NOTE_LEN } from '#lib/server/env.js';

// /api/logs/{id}: owner data, like the journal page's updateActivity and
// deleteActivity actions, so write-scope and caretaker tokens get 403. A
// missing event and one on a companion the token can't access both read as
// 404, so ids can't be probed.
async function loadAllowedEvent(id: string, user: { id: string; role: UserRole }, locale: Locale) {
	const row = await db.query.dailyEvents.findFirst({ where: eq(schema.dailyEvents.id, id) });
	const allowed = row && (await listAllowedCompanions(user)).includes(row.companionId);
	if (!row || !allowed) error(404, t(locale, 'error.eventNotFound'), { code: 'notFound' });
	return row;
}

// PATCH: partial update of notes, durationMinutes and loggedAt. Fields left
// out are unchanged; null clears notes or durationMinutes. Naturally
// idempotent. Type and subtypes stay as logged: changing them needs the
// species checks of the journal page and is out of scope here. A duration on an
// activity that doesn't take one is a 400, not dropped as on create: the client
// asked to set that field.
export const PATCH = apiRouteZod(
	LogUpdate,
	async ({ event, user, scope, locale, body }) => {
		requireNoteOwnerScope(scope, user, locale);
		const row = await loadAllowedEvent(event.params.id!, user, locale);

		const set: Partial<typeof schema.dailyEvents.$inferInsert> = {};
		if (body.notes !== undefined) set.notes = body.notes?.trim() || null;
		if (body.durationMinutes !== undefined) {
			if (body.durationMinutes !== null) {
				const choice = await resolveCustomActivityChoice(row);
				if (!durationAllowed(row.type, choice.ok ? choice.custom : null)) {
					error(400, t(locale, 'error.durationNotAllowed'), { code: 'invalidDuration' });
				}
			}
			set.durationMinutes = body.durationMinutes;
		}
		if (body.loggedAt !== undefined) {
			const parsed = parseLoggedAt(body.loggedAt);
			if (!parsed) error(400, t(locale, 'error.invalidLoggedAt'), { code: 'invalidLoggedAt' });
			set.loggedAt = parsed;
		}

		if (Object.keys(set).length > 0) {
			await db.update(schema.dailyEvents).set(set).where(eq(schema.dailyEvents.id, row.id));
		}
		// The event can be deleted between the load above and the read-back.
		const updated = await db.query.dailyEvents.findFirst({
			where: eq(schema.dailyEvents.id, row.id)
		});
		if (!updated) error(404, t(locale, 'error.eventNotFound'), { code: 'notFound' });
		return Response.json(toApiDailyEvent(updated));
	},
	(issue, locale) => {
		if (issue.path[0] === 'notes' && issue.code === 'too_big') {
			return {
				code: 'noteTooLong',
				message: t(locale, 'error.noteTooLong', { max: MAX_NOTE_LEN })
			};
		}
		if (issue.path[0] === 'durationMinutes') {
			return { code: 'invalidDuration', message: t(locale, 'error.invalidDuration') };
		}
		return undefined;
	}
);

// DELETE is not idempotent: a retry after a lost response gets 404.
export const DELETE = apiRoute(async ({ event, user, scope, locale }) => {
	requireNoteOwnerScope(scope, user, locale);
	const row = await loadAllowedEvent(event.params.id!, user, locale);
	await db.delete(schema.dailyEvents).where(eq(schema.dailyEvents.id, row.id));
	return new Response(null, { status: 204 });
});
