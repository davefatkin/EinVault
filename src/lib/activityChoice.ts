import { DAILY_EVENT_TYPES, type DailyEventType } from '#lib/activityTypes.js';
import { durationAllowed } from '#lib/customActivities.js';

/** A picker value: a built-in activity type, or `custom:<id>` for a custom activity. */
export type ActivityChoice = DailyEventType | `custom:${string}`;

const CUSTOM_PREFIX = 'custom:';

export function choiceCustomId(choice: string | null | undefined): string | null {
	if (!choice?.startsWith(CUSTOM_PREFIX)) return null;
	const id = choice.slice(CUSTOM_PREFIX.length);
	return id.length > 0 ? id : null;
}

/** Custom choices store as type 'other'; built-ins pass through; anything else is null. */
export function choiceType(choice: string | null | undefined): DailyEventType | null {
	if (!choice) return null;
	if (choiceCustomId(choice) !== null) return 'other';
	return (DAILY_EVENT_TYPES as readonly string[]).includes(choice)
		? (choice as DailyEventType)
		: null;
}

export function toChoice(
	type: DailyEventType,
	customActivityId: string | null | undefined
): ActivityChoice {
	return customActivityId ? `custom:${customActivityId}` : type;
}

/**
 * Whether the choice takes a duration. `saved` covers an archived custom
 * activity that is off the list: its stored setting still applies.
 */
export function choiceHasDuration(
	choice: string | null | undefined,
	customActivities: { id: string; hasDuration: boolean }[],
	saved?: { id: string; hasDuration: boolean } | null
): boolean {
	if (!choice) return false;
	const id = choiceCustomId(choice);
	const custom =
		id === null
			? null
			: (customActivities.find((c) => c.id === id) ?? (saved && saved.id === id ? saved : null));
	// A custom choice with no known activity has no duration.
	if (id !== null && !custom) return false;
	const type = choiceType(choice);
	return type ? durationAllowed(type, custom) : false;
}
