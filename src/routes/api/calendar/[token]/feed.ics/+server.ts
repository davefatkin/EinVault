import type { RequestHandler } from './$types';
import { t } from '#lib/i18n/index.js';
import { CALENDAR_FEED_ENABLED, CALENDAR_FEED_HISTORY_DAYS } from '#lib/server/env.js';
import { userByFeedToken } from '#lib/server/calendarToken.js';
import {
	feedDetailsFor,
	feedTimezone,
	getCalendarItems,
	type CalendarKind
} from '#lib/server/calendar.js';
import { buildCalendar } from '#lib/server/calendarIcs.js';

const KNOWN_KINDS: CalendarKind[] = ['health', 'reminder', 'shift'];

function notFound(): Response {
	return new Response('Not found', { status: 404 });
}

export const GET: RequestHandler = async ({ params, url, locals }) => {
	if (!CALENDAR_FEED_ENABLED) return notFound();

	const user = await userByFeedToken(params.token);
	if (!user) return notFound();

	const types = (url.searchParams.get('type') ?? '')
		.split(',')
		.map((s) => s.trim())
		.filter((s): s is CalendarKind => (KNOWN_KINDS as string[]).includes(s));
	const companionIds = url.searchParams
		.getAll('companion')
		.flatMap((v) => v.split(','))
		.map((s) => s.trim())
		.filter(Boolean);

	const tz = feedTimezone();
	const locale = user.locale ?? locals.locale;
	const labels = {
		shift: t(locale, 'layout.caretaker.shiftCalendarEvent'),
		vet: t(locale, 'calendar.feed.vetLabel')
	};

	let body: string;
	try {
		const items = await getCalendarItems(
			{ id: user.id, role: user.role },
			{
				types,
				companionIds,
				historyDays: CALENDAR_FEED_HISTORY_DAYS,
				now: new Date(),
				details: feedDetailsFor(user)
			}
		);
		body = buildCalendar(items, tz, labels);
	} catch {
		body = buildCalendar([], tz, labels);
	}

	return new Response(body, {
		headers: {
			'Content-Type': 'text/calendar; charset=utf-8',
			'Cache-Control': 'private, max-age=300'
		}
	});
};
