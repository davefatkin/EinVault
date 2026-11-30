import { eq, inArray } from 'drizzle-orm';
import * as env from '$app/env/private';
import { db, schema } from '#lib/server/db/index.js';
import { getUpcomingShifts } from '#lib/server/shifts.js';
import { isMidnightInZone, timezoneProblem, type TimezoneProblem } from '#lib/server/ics.js';
import { reminderRecurrence, type Recurrence } from '#lib/server/calendarRrule.js';
import { markdownToPlainText } from '#lib/markdown-plain.js';

export type CalendarKind = 'health' | 'reminder' | 'shift';

export interface CalendarItem {
	kind: CalendarKind;
	uid: string;
	companionId: string | null;
	companionName: string | null;
	title: string;
	start: Date;
	/** On all-day items: the last included day (inclusive). */
	end?: Date;
	allDay: boolean;
	recurrence?: Recurrence;
	/** Detail fields below are plain text and only set when the feed opts in. */
	notes?: string;
	vetName?: string;
	vetClinic?: string;
	description?: string;
}

export interface CalendarFilters {
	types: CalendarKind[]; // empty = all
	companionIds: string[]; // empty = all visible
	historyDays: number; // 0 = no lower bound
	now: Date;
	/** Include notes, vet details and reminder descriptions. */
	details?: boolean;
}

interface FeedUser {
	id: string;
	role: 'admin' | 'member' | 'caretaker';
}

/** Caretakers never get details, whatever the stored flag says. */
export function feedDetailsFor(user: { role: string; calendarFeedDetails: boolean }): boolean {
	return user.calendarFeedDetails && user.role !== 'caretaker';
}

function trimmed(value: string | null): string | undefined {
	const v = value?.trim();
	return v ? v : undefined;
}

function plainText(markdown: string | null): string | undefined {
	if (!markdown) return undefined;
	try {
		return trimmed(markdownToPlainText(markdown));
	} catch {
		// A pathological note (deeply nested markup) must not take the feed down.
		return trimmed(markdown);
	}
}

function defined<T extends object>(fields: T): Partial<T> {
	return Object.fromEntries(
		Object.entries(fields).filter(([, v]) => v !== undefined)
	) as Partial<T>;
}

export function feedTimezone(): string {
	return env.TZ?.trim() || 'UTC';
}

export function feedTimezoneProblem(): TimezoneProblem {
	return timezoneProblem(env.TZ);
}

function wants(filters: CalendarFilters, kind: CalendarKind): boolean {
	return filters.types.length === 0 || filters.types.includes(kind);
}

async function visibleCompanions(user: FeedUser, companionIds: string[]) {
	const rows = await db.query.companions.findMany({
		where: eq(schema.companions.isActive, true)
	});
	let visible = rows;
	if (user.role === 'caretaker') {
		const assigned = await db.query.companionCaretakers.findMany({
			where: eq(schema.companionCaretakers.userId, user.id)
		});
		const assignedIds = new Set(assigned.map((a) => a.companionId));
		visible = visible.filter((c) => assignedIds.has(c.id));
	}
	if (companionIds.length > 0) {
		const want = new Set(companionIds);
		visible = visible.filter((c) => want.has(c.id));
	}
	return visible;
}

export async function getCalendarItems(
	user: FeedUser,
	filters: CalendarFilters
): Promise<CalendarItem[]> {
	const companions = await visibleCompanions(user, filters.companionIds);
	const nameById = new Map(companions.map((c) => [c.id, c.name]));
	const ids = companions.map((c) => c.id);
	const lower =
		filters.historyDays > 0
			? new Date(filters.now.getTime() - filters.historyDays * 24 * 60 * 60 * 1000)
			: null;
	const tz = feedTimezone();
	const details = filters.details === true;
	const items: CalendarItem[] = [];
	// Reminders whose logged health event is in the feed; the event stands in for them.
	const shownEventReminders = new Set<string>();

	if (ids.length > 0 && wants(filters, 'health')) {
		const health = await db.query.healthEvents.findMany({
			where: inArray(schema.healthEvents.companionId, ids)
		});
		for (const h of health) {
			const isIncident = h.type === 'incident';
			if (lower) {
				if (!isIncident && h.occurredAt < lower) continue;
				if (isIncident && h.resolvedAt && h.resolvedAt < lower) continue;
			}
			items.push({
				kind: 'health',
				uid: `health-${h.id}@einvault`,
				companionId: h.companionId,
				companionName: nameById.get(h.companionId) ?? null,
				title: h.title,
				start: h.occurredAt,
				...(isIncident ? { end: h.resolvedAt ?? undefined } : {}),
				allDay: isIncident || isMidnightInZone(h.occurredAt, tz),
				...(details
					? defined({
							notes: plainText(h.notes),
							vetName: trimmed(h.vetName),
							vetClinic: trimmed(h.vetClinic)
						})
					: {})
			});
			if (h.reminderId) shownEventReminders.add(h.reminderId);
		}
	}

	if (ids.length > 0 && wants(filters, 'reminder')) {
		const reminders = await db.query.reminders.findMany({
			where: inArray(schema.reminders.companionId, ids)
		});
		const seriesAnchored = new Set<string>();
		for (const r of reminders) {
			const companionName = nameById.get(r.companionId) ?? null;
			const extra = () => (details ? defined({ description: plainText(r.description) }) : {});
			if (r.isRecurring) {
				const seriesKey = r.seriesId ?? r.id;
				if (r.completedAt === null) {
					if (seriesAnchored.has(seriesKey)) continue;
					seriesAnchored.add(seriesKey);
					items.push({
						kind: 'reminder',
						uid: `reminder-series-${seriesKey}@einvault`,
						companionId: r.companionId,
						companionName,
						title: r.title,
						start: r.dueAt,
						allDay: false,
						recurrence: reminderRecurrence(r, r.dueAt, tz) ?? undefined,
						...extra()
					});
				} else {
					// A skipped occurrence never happened — keep it off the calendar.
					if (r.outcome === 'skipped') continue;
					if (shownEventReminders.has(r.id)) continue;
					if (lower && r.dueAt < lower) continue;
					items.push({
						kind: 'reminder',
						uid: `reminder-${r.id}@einvault`,
						companionId: r.companionId,
						companionName,
						title: r.title,
						start: r.dueAt,
						allDay: false,
						...extra()
					});
				}
			} else {
				if (r.completedAt !== null && shownEventReminders.has(r.id)) continue;
				if (lower && r.dueAt < lower) continue;
				items.push({
					kind: 'reminder',
					uid: `reminder-${r.id}@einvault`,
					companionId: r.companionId,
					companionName,
					title: r.title,
					start: r.dueAt,
					allDay: false,
					...extra()
				});
			}
		}
	}

	if (user.role === 'caretaker' && wants(filters, 'shift') && filters.companionIds.length === 0) {
		const shifts = await getUpcomingShifts(user.id);
		for (const s of shifts) {
			items.push({
				kind: 'shift',
				uid: `shift-${s.id}@einvault`,
				companionId: null,
				companionName: null,
				title: '',
				start: s.startAt,
				end: s.endAt,
				allDay: false
			});
		}
	}

	return items;
}
