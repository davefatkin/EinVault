import { ACTIVITY_HAS_DURATION } from '#lib/i18n/labels.js';
import type { DailyEventType } from '#lib/activityTypes.js';

export const CUSTOM_ACTIVITY_NAME_MAX = 60;
export const CUSTOM_ACTIVITY_INSTRUCTIONS_MAX = 5000;
export const CUSTOM_ACTIVITY_ICON_MAX = 16;

export type CustomActivityOption = {
	id: string;
	name: string;
	icon: string | null;
	hasDuration: boolean;
	instructions: string | null;
};

export type CustomActivityRef = {
	name: string;
	icon: string | null;
	hasDuration: boolean;
};

/** Exactly one grapheme cluster and at most CUSTOM_ACTIVITY_ICON_MAX UTF-16 units. */
export function isValidIcon(value: string): boolean {
	if (value.length === 0 || value.length > CUSTOM_ACTIVITY_ICON_MAX) return false;
	const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
	let count = 0;
	for (const _ of segmenter.segment(value)) {
		void _;
		if (++count > 1) return false;
	}
	return count === 1;
}

/** A custom activity decides for itself; otherwise the built-in type does. */
export function durationAllowed(
	type: DailyEventType,
	custom: { hasDuration: boolean } | null
): boolean {
	return custom ? custom.hasDuration : ACTIVITY_HAS_DURATION[type];
}
