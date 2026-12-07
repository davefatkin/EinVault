import { and, eq, gt, gte, sql } from 'drizzle-orm';
import { db, schema } from '#lib/server/db/index.js';
import { ACTIVITY_HAS_DURATION } from '#lib/i18n/labels.js';
import { addDaysISO } from '#lib/moodTrend.js';
import {
	ACTIVITY_TIME_MAX,
	compareSeries,
	type ActivityTotal,
	seriesKey,
	weekStartOf,
	type ActivityTimeData,
	type ActivityTimeSeries
} from '#lib/activityTime.js';

export type { ActivityTimeData } from '#lib/activityTime.js';

const { dailyEvents, customActivities } = schema;
const DAY_MS = 86_400_000;

/**
 * Logged minutes for the last 12 weeks (oldest first, the last one holding
 * `today`), per week and series. Only entries with a stored duration count,
 * whatever their activity says today. Days follow the server's local time.
 */
export async function loadActivityTime(
	companionId: string,
	opts: { today: string; weekStart: 0 | 1 }
): Promise<ActivityTimeData> {
	const lastStart = weekStartOf(opts.today, opts.weekStart);
	const starts = Array.from({ length: ACTIVITY_TIME_MAX }, (_, i) =>
		addDaysISO(lastStart, -7 * (ACTIVITY_TIME_MAX - 1 - i))
	);
	const first = starts[0];
	const last = addDaysISO(lastStart, 6);

	const day = sql<string>`date(${dailyEvents.loggedAt}, 'unixepoch', 'localtime')`;
	const rows = await db
		.select({
			day,
			type: dailyEvents.type,
			customActivityId: dailyEvents.customActivityId,
			name: customActivities.name,
			icon: customActivities.icon,
			minutes: sql<number>`sum(${dailyEvents.durationMinutes})`
		})
		.from(dailyEvents)
		.leftJoin(customActivities, eq(customActivities.id, dailyEvents.customActivityId))
		.where(
			and(
				eq(dailyEvents.companionId, companionId),
				gt(dailyEvents.durationMinutes, 0),
				// Coarse bound with slack for any UTC offset; the day check decides.
				gte(dailyEvents.loggedAt, new Date(Date.parse(`${first}T00:00:00Z`) - 2 * DAY_MS)),
				sql`${day} between ${first} and ${last}`
			)
		)
		.groupBy(day, dailyEvents.type, dailyEvents.customActivityId);

	const weeks = starts.map((start) => ({ start, minutes: {} as Record<string, number> }));
	const byStart = new Map(weeks.map((w) => [w.start, w]));
	const series = new Map<string, ActivityTimeSeries>();

	for (const row of rows) {
		const key = seriesKey(row.type, row.customActivityId);
		const week = byStart.get(weekStartOf(row.day, opts.weekStart));
		if (!week) continue;
		week.minutes[key] = (week.minutes[key] ?? 0) + Number(row.minutes);
		if (!series.has(key)) {
			series.set(key, {
				key,
				type: row.type,
				customActivity:
					row.customActivityId && row.name !== null ? { name: row.name, icon: row.icon } : null
			});
		}
	}

	const ordered = [...series.values()].sort(compareSeries);

	return { weeks, series: ordered, totals: await loadTotals(companionId) };
}

/**
 * Lifetime totals per activity. One entry is one session; minutes count only
 * stored durations. Timed built-ins and any built-in with logged time are
 * listed, plus every custom activity with an entry (archived included).
 * Biggest first: minutes, then sessions, then stack order.
 */
async function loadTotals(companionId: string): Promise<ActivityTotal[]> {
	const rows = await db
		.select({
			type: dailyEvents.type,
			customActivityId: dailyEvents.customActivityId,
			name: customActivities.name,
			icon: customActivities.icon,
			sessions: sql<number>`count(*)`,
			minutes: sql<number>`sum(case when ${dailyEvents.durationMinutes} > 0 then ${dailyEvents.durationMinutes} else 0 end)`,
			lastAt: sql<number>`max(${dailyEvents.loggedAt})`
		})
		.from(dailyEvents)
		.leftJoin(customActivities, eq(customActivities.id, dailyEvents.customActivityId))
		.where(eq(dailyEvents.companionId, companionId))
		.groupBy(dailyEvents.type, dailyEvents.customActivityId);

	const totals: ActivityTotal[] = [];
	for (const row of rows) {
		const minutes = Number(row.minutes);
		const custom = row.customActivityId !== null && row.name !== null;
		if (!custom && minutes <= 0 && !ACTIVITY_HAS_DURATION[row.type]) continue;
		totals.push({
			key: seriesKey(row.type, row.customActivityId),
			type: row.type,
			customActivity: custom ? { name: row.name as string, icon: row.icon } : null,
			sessions: Number(row.sessions),
			minutes,
			lastAt: new Date(Number(row.lastAt) * 1000)
		});
	}
	return totals.sort(
		(a, b) => b.minutes - a.minutes || b.sessions - a.sessions || compareSeries(a, b)
	);
}
