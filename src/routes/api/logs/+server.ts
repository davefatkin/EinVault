import { error } from '@sveltejs/kit';
import { and, eq, gte, lt } from 'drizzle-orm';
import { t } from '#lib/i18n/index.js';
import { db, schema } from '#lib/server/db/index.js';
import { apiRoute, apiRouteZod } from '#lib/server/auth/api-request.js';
import { withIdempotency } from '#lib/server/api-idempotency.js';
import { throwCareError } from '#lib/server/care-errors.js';
import { logDailyEvent } from '#lib/server/daily-events.js';
import { requireFullScope, requireAllowedCompanion } from '#lib/server/api-guards.js';
import { toApiDailyEvent } from '#lib/server/api-serializers.js';
import { isValidDate, parseCompanionTargets, parseLoggedAt } from '#lib/server/validation.js';
import { LogRequest } from '#lib/server/openapi/schemas.js';
import { MAX_NOTE_LEN } from '#lib/server/env.js';
import { paginate } from '#lib/server/pagination.js';

// Read-back: GET /api/logs?companionId=&date=YYYY-MM-DD (date optional). Returns
// the token user's readable daily events for that companion, newest first.
export const GET = apiRoute(async ({ event, user, scope, locale }) => {
	// Write-only tokens (log-only devices) must not read back event notes.
	requireFullScope(scope, locale);
	const companionId = await requireAllowedCompanion(event.url, user, locale);

	const dateParam = event.url.searchParams.get('date');
	const filters = [eq(schema.dailyEvents.companionId, companionId)];
	if (dateParam) {
		if (!isValidDate(dateParam)) {
			error(400, t(locale, 'error.invalidDate'), { code: 'invalidDate' });
		}
		const start = new Date(`${dateParam}T00:00:00`);
		const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
		filters.push(gte(schema.dailyEvents.loggedAt, start), lt(schema.dailyEvents.loggedAt, end));
	}
	const { page, hasMore } = await paginate(event.url, locale, (take, offset) =>
		db.query.dailyEvents.findMany({
			where: and(...filters),
			// id last: one quick log fanned out to several companions shares loggedAt
			// and createdAt, and paging needs a fixed order among those ties.
			orderBy: (d, { desc }) => [desc(d.loggedAt), desc(d.createdAt), desc(d.id)],
			limit: take,
			offset
		})
	);
	return Response.json({ events: page.map(toApiDailyEvent), hasMore });
});

// Bearer-token endpoint (never reads locals.user): create one or more daily
// events headlessly. The LogRequest zod schema validates shape, the type enum,
// and the note-length cap, and drives the OpenAPI spec. The token acts as its
// user, so caretaker tokens keep the shift + assignment rules.
export const POST = apiRouteZod(
	LogRequest,
	async ({ event, user, tokenId, locale, body }) => {
		const companionIds = parseCompanionTargets(body);
		if (companionIds.length === 0) {
			error(400, t(locale, 'error.noCompanionsSelected'), { code: 'noCompanions' });
		}

		let loggedAt = new Date();
		if (body.loggedAt !== undefined) {
			const parsed = parseLoggedAt(body.loggedAt);
			if (!parsed) {
				error(400, t(locale, 'error.invalidLoggedAt'), { code: 'invalidLoggedAt' });
			}
			loggedAt = parsed;
		}

		return withIdempotency(
			{ request: event.request, tokenId, endpoint: 'logs', body },
			async () => {
				const result = await logDailyEvent(
					{ id: user.id, role: user.role },
					companionIds,
					{
						type: body.type,
						notes: body.notes?.trim() || null,
						durationMinutes: body.durationMinutes ?? null,
						subtypes: body.subtypes ?? null,
						loggedAt,
						customActivityId: body.customActivityId ?? null
					},
					// A subtype no target can take is a client error; one that fits
					// some targets is narrowed per row. Checked after authorization so
					// the species of unreachable ids never shapes the response.
					{ rejectUnusableSubtypes: true }
				);
				if (!result.ok) throwCareError(result.code, locale);
				return { status: 201, data: { ids: result.ids, eventGroupId: result.eventGroupId } };
			}
		);
	},
	(issue, locale) => {
		// Preserve the stable per-field codes devices branch on, instead of the
		// generic invalidBody zod would otherwise produce.
		if (issue.path[0] === 'type') {
			return { code: 'invalidType', message: t(locale, 'error.typeRequired') };
		}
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
