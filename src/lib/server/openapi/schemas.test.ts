import { describe, it, expect } from 'vitest';
import {
	toApiDailyEvent,
	toApiJournalEntry,
	toApiQuickLog,
	toApiCompanion,
	toApiCompanionMinimal,
	toApiNote,
	toApiHealthEvent,
	toApiWeightEntry,
	toApiReminder,
	toApiMedication,
	toApiMedicationMinimal,
	toApiShift,
	toApiUser,
	toApiUserPublic
} from '#lib/server/api-serializers.js';
import { DAILY_EVENT_TYPES } from '#lib/activityTypes.js';
import {
	DailyEventType,
	LoggedEvent,
	LogRequest,
	JournalEntry,
	QuickLog,
	ExecuteResponse,
	Companion,
	Note,
	HealthEvent,
	WeightEntry,
	Reminder,
	Medication,
	Shift,
	User,
	UserPublic
} from './schemas';

// Drift guard: the OpenAPI response schemas above are hand-maintained, not
// derived from the serializers, so nothing stops them from diverging from
// what a handler actually returns. This test builds one sample row per
// serializer and asserts the serialized keys exactly match the schema's
// declared keys (or, for the write-scope-minimal companion shape, that every
// key it returns is a subset of the full schema). PR2-4 extend this test as
// they add health/weight/reminder/user serializers.

describe('custom activity api shapes', () => {
	it('LogRequest parses with and without customActivityId', () => {
		const base = { companionId: 'c1', type: 'other' as const };
		expect(LogRequest.safeParse(base).success).toBe(true);
		expect(LogRequest.safeParse({ ...base, customActivityId: 'ca-1' }).success).toBe(true);
		expect(LogRequest.safeParse({ ...base, customActivityId: '' }).success).toBe(false);
		expect(LogRequest.safeParse({ ...base, customActivityId: 'a b' }).success).toBe(false);
	});

	it('toApiDailyEvent emits customActivityId null for plain rows', () => {
		const result = toApiDailyEvent({
			id: 'e',
			companionId: 'c',
			type: 'walk',
			notes: null,
			durationMinutes: null,
			subtypes: null,
			loggedAt: new Date(),
			createdAt: new Date(),
			loggedBy: 'u',
			eventGroupId: null,
			customActivityId: null
		});
		expect(result.customActivityId).toBeNull();
	});
});

describe('response schemas match their serializers', () => {
	it('toApiDailyEvent output keys match LoggedEvent.shape', () => {
		const row = {
			id: 'evt-1',
			companionId: 'comp-1',
			type: 'walk' as const,
			notes: 'a note',
			durationMinutes: 15,
			subtypes: null,
			loggedAt: new Date(),
			createdAt: new Date(),
			loggedBy: 'user-1',
			eventGroupId: 'grp-1',
			customActivityId: null
		};
		const result = toApiDailyEvent(row);
		expect(Object.keys(result).sort()).toEqual(Object.keys(LoggedEvent.shape).sort());
	});

	it('toApiJournalEntry output keys match JournalEntry.shape', () => {
		const row = {
			id: 'jrn-1',
			companionId: 'comp-1',
			date: '2026-07-04',
			body: 'entry text',
			mood: 'good' as const,
			createdAt: new Date(),
			updatedAt: new Date(),
			loggedBy: 'user-1',
			updatedBy: 'user-1'
		};
		const result = toApiJournalEntry(row);
		expect(Object.keys(result).sort()).toEqual(Object.keys(JournalEntry.shape).sort());
	});

	it('toApiQuickLog output keys match QuickLog.shape', () => {
		const button = {
			id: 'ql-1',
			name: 'Walk',
			type: 'walk' as const,
			durationMinutes: 20,
			subtypes: [],
			customActivity: null,
			items: [],
			note: null,
			rememberAlso: false,
			companionIds: ['comp-1'],
			prefillCompanionIds: ['comp-1']
		};
		const result = toApiQuickLog(button);
		expect(Object.keys(result).sort()).toEqual(Object.keys(QuickLog.shape).sort());
	});

	it('toApiQuickLog exposes every item and fills top-level fields from the first activity', () => {
		const button = {
			id: 'ql-2',
			name: 'Morning',
			type: 'meal' as const,
			durationMinutes: null,
			subtypes: ['kibble'],
			customActivity: null,
			items: [
				{
					id: 'i1',
					position: 0,
					kind: 'activity' as const,
					type: 'meal' as const,
					subtypes: ['kibble'],
					durationMinutes: null,
					note: 'breakfast',
					customActivityId: null,
					customActivity: null
				},
				{
					id: 'i2',
					position: 1,
					kind: 'dose' as const,
					medicationId: 'med-1',
					medicationName: 'Apoquel',
					companionId: 'comp-1'
				},
				{
					id: 'i3',
					position: 2,
					kind: 'activity' as const,
					type: 'walk' as const,
					subtypes: [],
					durationMinutes: 30,
					note: null,
					customActivityId: null,
					customActivity: null
				}
			],
			note: 'breakfast',
			rememberAlso: false,
			companionIds: ['comp-1'],
			prefillCompanionIds: ['comp-1']
		};
		const result = toApiQuickLog(button);
		expect(QuickLog.parse(result)).toEqual(result);
		// id lets a client match an execute response's skipped[].itemId.
		expect(result.items).toEqual([
			{
				id: 'i1',
				position: 0,
				kind: 'activity',
				type: 'meal',
				subtypes: ['kibble'],
				durationMinutes: null,
				note: 'breakfast',
				customActivityId: null
			},
			{
				id: 'i2',
				position: 1,
				kind: 'dose',
				medicationId: 'med-1',
				medicationName: 'Apoquel',
				companionId: 'comp-1'
			},
			{
				id: 'i3',
				position: 2,
				kind: 'activity',
				type: 'walk',
				subtypes: [],
				durationMinutes: 30,
				note: null,
				customActivityId: null
			}
		]);
		expect(result.type).toBe('meal');
		expect(result.subtypes).toEqual(['kibble']);
		expect(Object.keys(ExecuteResponse.shape).sort()).toEqual(['doses', 'ids', 'skipped']);
	});

	it('toApiCompanion output keys match Companion.shape (full profile)', () => {
		const row = {
			id: 'comp-1',
			name: 'Ein',
			species: 'dog' as const,
			breed: 'Malinois',
			dob: '2020-01-01',
			dobApproximate: false,
			homecomingDate: null,
			sex: 'male' as const,
			weightUnit: 'kg' as const,
			microchip: '123456789',
			avatarPath: null,
			avatarProvider: 'local' as const,
			avatarStorageKey: null,
			bio: 'Good boy',
			feedingSchedule: 'Twice daily',
			walkSchedule: 'Morning and evening',
			medicationSchedule: null,
			emergencyContactName: 'Jane Doe',
			emergencyContactPhone: '555-0100',
			vetName: 'Dr. Smith',
			vetPhone: '555-0200',
			vetClinic: 'Downtown Vet',
			notesForSitter: 'Loves belly rubs',
			isActive: true,
			archivedAt: null,
			archiveNote: null,
			createdAt: new Date()
		};
		const result = toApiCompanion(row);
		expect(Object.keys(result).sort()).toEqual(Object.keys(Companion.shape).sort());
	});

	it('toApiNote output keys match Note.shape exactly', () => {
		const out = toApiNote({
			id: 'n1',
			companionId: 'c1',
			title: 't',
			body: '',
			sharedWithCaretakers: false,
			pinned: false,
			createdAt: new Date(),
			updatedAt: new Date(),
			loggedBy: null,
			updatedBy: null,
			tags: []
		});
		expect(Object.keys(out).sort()).toEqual(Object.keys(Note.shape).sort());
	});

	it('toApiCompanionMinimal output keys are a subset of Companion.shape', () => {
		const row = {
			id: 'comp-1',
			name: 'Ein',
			species: 'dog' as const,
			breed: null,
			dob: null,
			dobApproximate: false,
			homecomingDate: null,
			sex: null,
			weightUnit: 'kg' as const,
			microchip: null,
			avatarPath: null,
			avatarProvider: 'local' as const,
			avatarStorageKey: null,
			bio: null,
			feedingSchedule: null,
			walkSchedule: null,
			medicationSchedule: null,
			emergencyContactName: null,
			emergencyContactPhone: null,
			vetName: null,
			vetPhone: null,
			vetClinic: null,
			notesForSitter: null,
			isActive: true,
			archivedAt: null,
			archiveNote: null,
			createdAt: new Date()
		};
		const result = toApiCompanionMinimal(row);
		const schemaKeys = new Set(Object.keys(Companion.shape));
		for (const key of Object.keys(result)) {
			expect(schemaKeys.has(key)).toBe(true);
		}
	});

	it('toApiHealthEvent output keys match HealthEvent.shape', () => {
		const row = {
			id: 'health-1',
			companionId: 'comp-1',
			type: 'vet_visit' as const,
			title: 'Annual checkup',
			notes: 'All good',
			occurredAt: new Date(),
			vetName: 'Dr. Smith',
			vetClinic: 'Downtown Vet',
			severity: null,
			resolvedAt: null,
			createdAt: new Date(),
			loggedBy: 'user-1',
			reminderId: null
		};
		const result = toApiHealthEvent(row);
		expect(Object.keys(result).sort()).toEqual(Object.keys(HealthEvent.shape).sort());
	});

	it('toApiWeightEntry output keys match WeightEntry.shape', () => {
		const row = {
			id: 'weight-1',
			companionId: 'comp-1',
			weight: 12.5,
			unit: 'kg' as const,
			recordedAt: new Date(),
			notes: 'After breakfast',
			createdAt: new Date(),
			loggedBy: 'user-1'
		};
		const result = toApiWeightEntry(row);
		expect(Object.keys(result).sort()).toEqual(Object.keys(WeightEntry.shape).sort());
	});

	it('toApiReminder output keys match Reminder.shape', () => {
		const row = {
			id: 'rem-1',
			companionId: 'comp-1',
			title: 'Annual vaccination',
			description: 'Rabies booster',
			type: 'vaccination' as const,
			dueAt: new Date(),
			isRecurring: true,
			recurrenceUnit: 'year' as const,
			recurrenceInterval: 1,
			recurrenceAnchor: 'day_of_year' as const,
			recurrenceAnchorValue: 100,
			seriesId: 'series-1',
			completedAt: null,
			completedBy: null,
			outcome: null,
			createdAt: new Date(),
			loggedBy: 'user-1',
			notifyLeadDays: null,
			leadArmedAt: null,
			medicationId: null
		};
		const result = toApiReminder(row);
		expect(Object.keys(result).sort()).toEqual(Object.keys(Reminder.shape).sort());
	});

	it('toApiMedication output keys match Medication.shape', () => {
		const result = toApiMedication({
			id: 'm1',
			companionId: 'c1',
			name: 'Carprofen',
			dose: null,
			instructions: null,
			startedOn: '2026-11-01',
			endedOn: null,
			active: true,
			nextDueAt: null,
			lastGiven: null,
			schedule: [],
			doseUnits: 1,
			supply: null
		});
		expect(Object.keys(result).sort()).toEqual(Object.keys(Medication.shape).sort());
	});

	it('toApiMedicationMinimal keys are in Medication.shape; the rest are optional', () => {
		const result = toApiMedicationMinimal({
			id: 'm1',
			companionId: 'c1',
			name: 'Carprofen',
			dose: null,
			instructions: null,
			startedOn: '2026-11-01',
			endedOn: null,
			active: true,
			nextDueAt: null,
			lastGiven: null,
			schedule: [],
			doseUnits: 1,
			supply: null
		});
		const shape = Medication.shape as Record<string, { isOptional(): boolean }>;
		for (const key of Object.keys(result)) expect(shape[key]?.isOptional()).toBe(false);
		for (const key of Object.keys(shape).filter((k) => !(k in result)))
			expect(shape[key].isOptional()).toBe(true);
	});

	it('toApiShift output keys match Shift.shape', () => {
		const row = {
			id: 'shift-1',
			userId: 'user-1',
			startAt: new Date(),
			endAt: new Date(),
			notes: 'Evening feeding',
			createdAt: new Date()
		};
		const result = toApiShift(row);
		expect(Object.keys(result).sort()).toEqual(Object.keys(Shift.shape).sort());
	});

	// Security-critical: every column on `users` is populated here, including
	// the sensitive ones (passwordHash, totpSecret, oidcSubject, email, ntfy
	// topic, avatar storage keys, per-user settings). If toApiUser ever starts
	// returning one of those, this exact key-set match fails.
	it('toApiUser output keys match User.shape (never leaks sensitive columns)', () => {
		const row = {
			id: 'user-1',
			username: 'jdoe',
			displayName: 'Jane Doe',
			passwordHash: 'hashed-password',
			calendarFeedToken: 'feed-token-abc',
			calendarFeedDetails: false,
			role: 'caretaker' as const,
			isActive: true,
			createdAt: new Date(),
			lastLoginAt: new Date(),
			theme: 'dark' as const,
			locale: 'en' as const,
			email: 'jane@example.com',
			phone: '555-0100',
			oidcSubject: 'oidc-subject-1',
			oidcIssuer: 'https://idp.example.com',
			reminderUndoSeconds: 30,
			timeFormat: null,
			gettingStarted: 'auto' as const,
			gettingStartedSeenAt: null,
			gettingStartedCompletedOn: null,
			moodTrendDays: null,
			activityTimeWeeks: null,
			activityTimeHidden: null,
			defaultRecurrenceUnit: 'month' as const,
			notifyReminderEmail: true,
			notifyShiftEmail: true,
			notifyCelebrationEmail: false,
			notifyIncidentEmail: true,
			apiAccessEnabled: true,
			ntfyTopic: 'ntfy-topic-1',
			avatarPath: '/avatars/user-1.jpg',
			avatarProvider: 'local' as const,
			avatarStorageKey: 'avatar-storage-key-1',
			totpSecret: 'totp-secret-1',
			totpEnabledAt: new Date(),
			totpLastStep: 42
		};
		const result = toApiUser(row);
		expect(Object.keys(result).sort()).toEqual(Object.keys(User.shape).sort());
	});

	// Security-critical: member-scoped tokens get this reduced shape instead of
	// toApiUser, specifically to drop `username` (the login identifier).
	it('toApiUserPublic output keys match UserPublic.shape and omit username', () => {
		const row = {
			id: 'user-1',
			username: 'jdoe',
			displayName: 'Jane Doe',
			passwordHash: 'hashed-password',
			calendarFeedToken: 'feed-token-abc',
			calendarFeedDetails: false,
			role: 'caretaker' as const,
			isActive: true,
			createdAt: new Date(),
			lastLoginAt: new Date(),
			theme: 'dark' as const,
			locale: 'en' as const,
			email: 'jane@example.com',
			phone: '555-0100',
			oidcSubject: 'oidc-subject-1',
			oidcIssuer: 'https://idp.example.com',
			reminderUndoSeconds: 30,
			timeFormat: null,
			gettingStarted: 'auto' as const,
			gettingStartedSeenAt: null,
			gettingStartedCompletedOn: null,
			moodTrendDays: null,
			activityTimeWeeks: null,
			activityTimeHidden: null,
			defaultRecurrenceUnit: 'month' as const,
			notifyReminderEmail: true,
			notifyShiftEmail: true,
			notifyCelebrationEmail: false,
			notifyIncidentEmail: true,
			apiAccessEnabled: true,
			ntfyTopic: 'ntfy-topic-1',
			avatarPath: '/avatars/user-1.jpg',
			avatarProvider: 'local' as const,
			avatarStorageKey: 'avatar-storage-key-1',
			totpSecret: 'totp-secret-1',
			totpEnabledAt: new Date(),
			totpLastStep: 42
		};
		const result = toApiUserPublic(row);
		expect(Object.keys(result).sort()).toEqual(Object.keys(UserPublic.shape).sort());
		expect(Object.keys(result)).not.toContain('username');
	});

	it('species, event type and weight unit enums follow the canonical tuples', () => {
		expect(DailyEventType.options).toEqual([...DAILY_EVENT_TYPES]);
		expect(Companion.shape.species.options).toEqual(['dog', 'cat', 'other']);
		expect(Companion.shape.weightUnit.unwrap().unwrap().options).toEqual(['kg', 'lbs', 'g', 'oz']);
	});
});
