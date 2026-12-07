import type { DailyEventType } from '#lib/activityTypes.js';
import type { CustomActivityRef } from '#lib/customActivities.js';

// Client-safe shapes for the ordered items of a quick log. Kept free of
// server imports so Svelte components can use them.

export type QuickLogItemInput =
	| {
			kind: 'activity';
			type: DailyEventType;
			subtypes: string[];
			durationMinutes: number | null;
			note: string | null;
			customActivityId: string | null;
	  }
	| { kind: 'dose'; medicationId: string };

export type QuickLogItemView = { id: string; position: number } & (
	| {
			kind: 'activity';
			type: DailyEventType;
			subtypes: string[];
			durationMinutes: number | null;
			note: string | null;
			customActivityId: string | null;
			customActivity: CustomActivityRef | null;
	  }
	| { kind: 'dose'; medicationId: string; medicationName: string; companionId: string }
);

export type QuickLogRun = {
	eventIds: string[];
	doses: {
		doseId: string;
		medicationId: string;
		companionId: string;
		completedReminderId: string | null;
	}[];
	skipped: {
		itemId: string;
		reason:
			| 'alreadyGiven'
			| 'ended'
			| 'beforeStart'
			| 'notFound'
			| 'notTargeted'
			| 'caretaker'
			| 'speciesNotAllowed'
			| 'notAllowed';
	}[];
};
