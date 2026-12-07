import type { DailyEventType } from '#lib/activityTypes.js';
import type { Locale } from '#lib/i18n/index.js';
import { addDaysISO } from '#lib/moodTrend.js';

export const ACTIVITY_TIME_RANGES = [4, 12] as const;
export type ActivityTimeRange = (typeof ACTIVITY_TIME_RANGES)[number];
export const ACTIVITY_TIME_DEFAULT: ActivityTimeRange = 4;
export const ACTIVITY_TIME_MAX: ActivityTimeRange = 12;

/** Limits on the saved hidden list: number of keys and characters per key. */
export const ACTIVITY_TIME_HIDDEN_MAX = 50;
export const ACTIVITY_TIME_KEY_MAX = 70;

export type ActivityTimeSeries = {
	key: string;
	type: DailyEventType;
	customActivity: { name: string; icon: string | null } | null;
};

export type ActivityTimeData = {
	weeks: { start: string; minutes: Record<string, number> }[];
	series: ActivityTimeSeries[];
};

export function isActivityTimeRange(v: unknown): v is ActivityTimeRange {
	return typeof v === 'number' && (ACTIVITY_TIME_RANGES as readonly number[]).includes(v);
}

export function resolveActivityTimeWeeks(stored: number | null | undefined): ActivityTimeRange {
	return isActivityTimeRange(stored) ? stored : ACTIVITY_TIME_DEFAULT;
}

/** `custom:<id>` for a custom activity, `type:<type>` for a built-in. */
export function seriesKey(type: DailyEventType, customActivityId: string | null): string {
	return customActivityId ? `custom:${customActivityId}` : `type:${type}`;
}

/** The first day (YYYY-MM-DD) of the week holding `ymd`; weekStart 0 is Sunday, 1 Monday. */
export function weekStartOf(ymd: string, weekStart: 0 | 1): string {
	const [y, m, d] = ymd.split('-').map(Number);
	const weekday = new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay();
	return addDaysISO(ymd, -((weekday - weekStart + 7) % 7));
}

// Color slots, defined as CSS variables in ActivityTimeCard. Walk, play and
// grooming are the built-ins that normally carry time, so they own the first
// three; the rest of the built-ins share the neutral. Custom activities take
// slots 4 to 8 by name, and any past that fold into the neutral (a ninth hue
// is no longer safe to tell apart). Walk and play are swapped from slot order
// so the pairs that touch when grooming or play has no time (play next to the
// first custom activity, walk next to grooming) stay distinct under color
// vision deficiency.
const BUILTIN_SLOT: Partial<Record<DailyEventType, number>> = { walk: 2, play: 1, grooming: 3 };
const CUSTOM_SLOTS = [4, 5, 6, 7, 8];
const NEUTRAL = 'var(--at-neutral)';

/** Series key to CSS color. Pass every series of the loaded data so colors stay put. */
export function seriesColors(series: ActivityTimeSeries[]): Record<string, string> {
	const out: Record<string, string> = {};
	const customs = series
		.filter((s) => s.customActivity)
		.sort((a, b) => a.customActivity!.name.localeCompare(b.customActivity!.name));
	customs.forEach((s, i) => {
		out[s.key] = i < CUSTOM_SLOTS.length ? `var(--at-${CUSTOM_SLOTS[i]})` : NEUTRAL;
	});
	for (const s of series) {
		if (s.customActivity) continue;
		const slot = BUILTIN_SLOT[s.type];
		out[s.key] = slot ? `var(--at-${slot})` : NEUTRAL;
	}
	return out;
}

/** "Nov 30" style label for the first day of a week. */
export function formatWeekLabel(ymd: string, locale: Locale): string {
	const [y, m, d] = ymd.split('-').map(Number);
	return new Intl.DateTimeFormat(locale, {
		month: 'short',
		day: 'numeric',
		timeZone: 'UTC'
	}).format(new Date(Date.UTC(y, m - 1, d, 12)));
}
