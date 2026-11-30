import type { DailyEventType } from '#lib/activityTypes.js';

// Client-safe shapes for the ordered items of a quick log. Kept free of
// server imports so Svelte components can use them.

export type QuickLogItemInput =
	| {
			kind: 'activity';
			type: DailyEventType;
			subtypes: string[];
			durationMinutes: number | null;
			note: string | null;
	  }
	| { kind: 'dose'; medicationId: string };

export type QuickLogItemView = { id: string; position: number } & (
	| {
			kind: 'activity';
			type: DailyEventType;
			subtypes: string[];
			durationMinutes: number | null;
			note: string | null;
	  }
	| { kind: 'dose'; medicationId: string; medicationName: string; companionId: string }
);
