import { DAILY_EVENT_TYPES, type DailyEventType } from '#lib/activityTypes.js';
import { ACTIVITY_HAS_DURATION } from '#lib/i18n/labels.js';

/** A picker value: a built-in activity type, or `custom:<id>` for a custom activity. */
export type ActivityChoice = DailyEventType | `custom:${string}`;

const CUSTOM_PREFIX = 'custom:';

export function choiceCustomId(choice: string): string | null {
	if (!choice.startsWith(CUSTOM_PREFIX)) return null;
	const id = choice.slice(CUSTOM_PREFIX.length);
	return id.length > 0 ? id : null;
}

/** Custom choices store as type 'other'; built-ins pass through; anything else is null. */
export function choiceType(choice: string): DailyEventType | null {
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

export function choiceHasDuration(
	choice: string,
	customActivities: { id: string; hasDuration: boolean }[]
): boolean {
	const id = choiceCustomId(choice);
	if (id !== null) return customActivities.find((c) => c.id === id)?.hasDuration ?? false;
	const type = choiceType(choice);
	return type ? ACTIVITY_HAS_DURATION[type] : false;
}
