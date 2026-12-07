import { DAILY_EVENT_TYPES, type DailyEventType } from '#lib/activityTypes.js';
import type { Locale } from '#lib/i18n/index.js';
import { addDaysISO } from '#lib/moodTrend.js';

/** Saved range value meaning "all time" instead of a number of weeks. */
export const ACTIVITY_TIME_ALL = 0;
export const ACTIVITY_TIME_RANGES = [4, 12, ACTIVITY_TIME_ALL] as const;
export type ActivityTimeRange = (typeof ACTIVITY_TIME_RANGES)[number];
export const ACTIVITY_TIME_DEFAULT: ActivityTimeRange = 4;
export const ACTIVITY_TIME_MAX: 12 = 12;

/** Limits on the saved hidden list: number of keys, and the shape of each key. */
export const ACTIVITY_TIME_HIDDEN_MAX = 50;
export const ACTIVITY_TIME_KEY_RE = /^(type|custom):[A-Za-z0-9_-]{1,64}$/;

export type ActivityTimeSeries = {
	key: string;
	type: DailyEventType;
	customActivity: { name: string; icon: string | null } | null;
};

/** Lifetime totals for one activity: sessions, logged minutes, last time done. */
export type ActivityTotal = ActivityTimeSeries & {
	sessions: number;
	minutes: number;
	lastAt: Date;
};

export type ActivityTimeData = {
	weeks: { start: string; minutes: Record<string, number> }[];
	series: ActivityTimeSeries[];
	/** All-time totals, biggest first. */
	totals: ActivityTotal[];
};

export function isActivityTimeRange(v: unknown): v is ActivityTimeRange {
	return typeof v === 'number' && (ACTIVITY_TIME_RANGES as readonly number[]).includes(v);
}

/** Parses a submitted range; only the exact strings '4', '12' and '0' count. */
export function parseActivityTimeRange(raw: unknown): ActivityTimeRange | null {
	if (typeof raw !== 'string') return null;
	const found = ACTIVITY_TIME_RANGES.find((r) => String(r) === raw);
	return found ?? null;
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

/** Distinct palette slots (CSS variables --at-1 to --at-8 in ActivityTimeCard). */
export const ACTIVITY_TIME_SLOTS = 8;
/** Key of the merged segment holding every series past the last slot. */
export const ACTIVITY_TIME_TAIL_KEY = 'tail';
const NEUTRAL = 'var(--at-neutral)';

/** Stack order: built-ins in their usual order, then custom activities by name. */
export function compareSeries(a: ActivityTimeSeries, b: ActivityTimeSeries): number {
	if (a.customActivity && b.customActivity) {
		return a.customActivity.name.localeCompare(b.customActivity.name);
	}
	if (a.customActivity || b.customActivity) return a.customActivity ? 1 : -1;
	return DAILY_EVENT_TYPES.indexOf(a.type) - DAILY_EVENT_TYPES.indexOf(b.type);
}

export type SeriesPalette = {
	/** Every series in stack order. */
	ordered: ActivityTimeSeries[];
	/** Series key to CSS color. */
	colors: Record<string, string>;
	/** Series past the last slot: neutral, and merged into one segment per bar. */
	tail: Set<string>;
};

/**
 * Slots go to the series present in the loaded data, in stack order, so
 * neighbors in a bar take neighboring (validated) slots. Pass every loaded
 * series, not the visible ones, so hiding one or switching the range never
 * repaints the others. Past the last slot a hue is no longer safe to tell
 * apart, so the rest share the neutral and draw as one merged segment.
 */
export function seriesPalette(series: ActivityTimeSeries[]): SeriesPalette {
	const ordered = [...series].sort(compareSeries);
	const colors: Record<string, string> = {};
	const tail = new Set<string>();
	ordered.forEach((s, i) => {
		if (i < ACTIVITY_TIME_SLOTS) {
			colors[s.key] = `var(--at-${i + 1})`;
		} else {
			colors[s.key] = NEUTRAL;
			tail.add(s.key);
		}
	});
	return { ordered, colors, tail };
}

export type WeekSegment = {
	key: string;
	color: string;
	minutes: number;
	parts: { series: ActivityTimeSeries; minutes: number }[];
};

/**
 * One week's stacked segments: one per visible slotted series with time,
 * then the visible tail series summed into a single neutral segment.
 * `visible` must be in stack order.
 */
export function weekSegments(
	minutes: Record<string, number>,
	visible: ActivityTimeSeries[],
	palette: SeriesPalette
): WeekSegment[] {
	const segments: WeekSegment[] = [];
	const tailParts: WeekSegment['parts'] = [];
	for (const s of visible) {
		const m = minutes[s.key] ?? 0;
		if (m <= 0) continue;
		if (palette.tail.has(s.key)) tailParts.push({ series: s, minutes: m });
		else
			segments.push({
				key: s.key,
				color: palette.colors[s.key],
				minutes: m,
				parts: [{ series: s, minutes: m }]
			});
	}
	if (tailParts.length > 0) {
		segments.push({
			key: ACTIVITY_TIME_TAIL_KEY,
			color: NEUTRAL,
			minutes: tailParts.reduce((sum, p) => sum + p.minutes, 0),
			parts: tailParts
		});
	}
	return segments;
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
