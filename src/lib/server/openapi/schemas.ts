import { z } from './z';
import { MAX_NOTE_LEN } from '#lib/textLimits.js';
import { NOTE_TITLE_MAX_LEN, NOTE_BODY_MAX_LEN, NOTE_MAX_TAGS } from '#lib/notes.js';
import { DAILY_EVENT_TYPES, SPECIES, WEIGHT_UNITS } from '#lib/activityTypes.js';

// Shared zod schemas for the Bearer API. Single source of truth: the route
// validates against these AND the OpenAPI spec is generated from them, so the
// docs can't drift from what the endpoint actually accepts.

export const DailyEventType = z.enum(DAILY_EVENT_TYPES).openapi('DailyEventType');

export const LogRequest = z
	.object({
		companionId: z.string().min(1).optional().openapi({ description: 'Single target companion.' }),
		companionIds: z
			.array(z.string().min(1))
			.max(50)
			.optional()
			.openapi({ description: 'Multiple target companions (takes precedence over companionId).' }),
		type: DailyEventType,
		notes: z.string().max(MAX_NOTE_LEN).optional(),
		durationMinutes: z.number().int().positive().max(480).optional(),
		subtypes: z.array(z.string()).max(10).optional().openapi({
			description:
				"Optional subtype values. Allowed values depend on type and the companion's species, e.g. bathroom: pee|poop (dogs), litter: pee|poop|scoop|change (cats). Order is not significant."
		}),
		customActivityId: z
			.string()
			.min(1)
			.max(64)
			.regex(/^[A-Za-z0-9_-]+$/)
			.optional()
			.openapi({
				description:
					'Id from GET /api/custom-activities. Only valid with type "other"; archived activities are accepted.'
			}),
		loggedAt: z.string().optional().openapi({
			format: 'date-time',
			description: 'ISO 8601. Defaults to now; bounded to now-5y..now+1d.'
		})
	})
	.strict()
	.openapi('LogRequest', {
		// Concrete example so the docs Try-It seeds a body with a target companion:
		// companionId/companionIds are both optional in the schema (one or the
		// other), so the generic example builder would otherwise omit both.
		example: { companionId: 'companion-id-here', type: 'walk', durationMinutes: 30 }
	});

export type LogRequestBody = z.infer<typeof LogRequest>;

export const LogUpdate = z
	.object({
		notes: z.string().max(MAX_NOTE_LEN).nullable().optional().openapi({
			description: 'New notes; null or an empty string clears them.'
		}),
		durationMinutes: z.number().int().positive().max(480).nullable().optional().openapi({
			description:
				'New duration in minutes; null clears it. Rejected with invalidDuration on an activity that takes no duration.'
		}),
		loggedAt: z.string().optional().openapi({
			format: 'date-time',
			description: 'ISO 8601; bounded to now-5y..now+1d.'
		})
	})
	.strict()
	.openapi('LogUpdate', { example: { notes: 'Evening walk', durationMinutes: 30 } });

export const LogResponse = z
	.object({
		ids: z.array(z.string()),
		eventGroupId: z.string().nullable()
	})
	.openapi('LogResponse');

// The stable machine-parseable error envelope every endpoint returns on failure.
export const ApiError = z
	.object({
		code: z.string().openapi({ example: 'noteTooLong' }),
		message: z.string(),
		status: z.number().int().optional().openapi({ example: 400 })
	})
	.openapi('ApiError');

// Common/minimal companion subset returned to both full- and write-scoped
// tokens (write-scope gets only id/name/species/isActive via
// toApiCompanionMinimal; full-scope gets the rest via toApiCompanion). Fields
// write-scope omits are optional here rather than claimed unconditionally.
export const Companion = z
	.object({
		id: z.string(),
		name: z.string(),
		species: z.enum(SPECIES),
		isActive: z.boolean(),
		breed: z.string().nullable().optional(),
		dob: z.string().nullable().optional(),
		dobApproximate: z.boolean().optional(),
		homecomingDate: z.string().nullable().optional(),
		sex: z.string().nullable().optional(),
		weightUnit: z.enum(WEIGHT_UNITS).nullable().optional(),
		microchip: z.string().nullable().optional(),
		bio: z.string().nullable().optional(),
		feedingSchedule: z.string().nullable().optional(),
		walkSchedule: z.string().nullable().optional(),
		medicationSchedule: z.string().nullable().optional().openapi({
			deprecated: true,
			description:
				'Deprecated. Active medications as markdown lines ("- Name, dose: instructions"); use /api/medications.'
		}),
		emergencyContactName: z.string().nullable().optional(),
		emergencyContactPhone: z.string().nullable().optional(),
		vetName: z.string().nullable().optional(),
		vetPhone: z.string().nullable().optional(),
		vetClinic: z.string().nullable().optional(),
		notesForSitter: z.string().nullable().optional().openapi({
			deprecated: true,
			description: 'Deprecated. Shared notes joined as markdown; use /api/notes.'
		}),
		archivedAt: z.string().nullable().optional(),
		archiveNote: z.string().nullable().optional(),
		createdAt: z.string().optional()
	})
	.openapi('Companion');

export const CompanionList = z.object({ companions: z.array(Companion) }).openapi('CompanionList');

export const LoggedEvent = z
	.object({
		id: z.string(),
		companionId: z.string(),
		type: DailyEventType,
		notes: z.string().nullable(),
		durationMinutes: z.number().int().nullable(),
		subtypes: z.array(z.string()).nullable(),
		loggedAt: z.string().openapi({ description: 'ISO 8601 timestamp.' }),
		eventGroupId: z.string().nullable(),
		customActivityId: z.string().nullable()
	})
	.openapi('LoggedEvent');

export const CustomActivity = z
	.object({
		id: z.string(),
		name: z.string(),
		icon: z.string().nullable(),
		hasDuration: z.boolean(),
		archived: z.boolean()
	})
	.openapi('CustomActivity');

export const CustomActivityList = z
	.object({ customActivities: z.array(CustomActivity) })
	.openapi('CustomActivityList');

export const LogListResponse = z
	.object({ events: z.array(LoggedEvent), hasMore: z.boolean() })
	.openapi('LogListResponse');

export const JournalEntry = z
	.object({
		id: z.string(),
		companionId: z.string(),
		date: z.string().openapi({ description: 'YYYY-MM-DD.' }),
		body: z.string().nullable(),
		mood: z.enum(['great', 'good', 'meh', 'off', 'sick']).nullable(),
		updatedAt: z.string()
	})
	.openapi('JournalEntry');

export const JournalReadResponse = z
	.object({ entry: JournalEntry.nullable() })
	.openapi('JournalReadResponse');

export const JournalPhotoResponse = z
	.object({
		id: z.string(),
		companionId: z.string(),
		date: z.string().openapi({ description: 'YYYY-MM-DD.' }),
		mediaType: z.enum(['photo', 'video']),
		status: z.enum(['ready', 'processing', 'claimed', 'failed']).openapi({
			description: 'processing while a video waits for transcoding.'
		}),
		caption: z.string().nullable(),
		url: z.string().openapi({ description: 'Path to fetch the stored file (session auth).' })
	})
	.openapi('JournalPhotoResponse');

export const JournalWriteResponse = z
	.object({ id: z.string(), companionId: z.string(), date: z.string() })
	.openapi('JournalWriteResponse');

export const JournalRequest = z
	.object({
		companionId: z.string().min(1),
		date: z.string().optional().openapi({ description: 'YYYY-MM-DD; default today.' }),
		body: z.string().optional().openapi({ description: 'Absent preserves stored text.' }),
		mood: z.enum(['great', 'good', 'meh', 'off', 'sick']).optional()
	})
	.strict()
	.openapi('JournalRequest');

const quickLogItemBase = {
	id: z.string().openapi({ description: 'Matches skipped[].itemId in an execute response.' }),
	position: z.number().int()
};

export const QuickLogItem = z
	.discriminatedUnion('kind', [
		z.object({
			...quickLogItemBase,
			kind: z.literal('activity'),
			type: DailyEventType,
			customActivityId: z.string().nullable(),
			subtypes: z.array(z.string()),
			durationMinutes: z.number().int().nullable(),
			note: z.string().nullable()
		}),
		z.object({
			...quickLogItemBase,
			kind: z.literal('dose'),
			medicationId: z.string(),
			medicationName: z.string(),
			companionId: z.string()
		})
	])
	.openapi('QuickLogItem');

export const QuickLog = z
	.object({
		id: z.string(),
		name: z.string(),
		type: DailyEventType,
		durationMinutes: z.number().int().nullable(),
		subtypes: z.array(z.string()),
		note: z.string().nullable(),
		items: z.array(QuickLogItem).openapi({
			description:
				'The routine in order. type, durationMinutes, subtypes and note above mirror the first activity item.'
		}),
		companionIds: z.array(z.string())
	})
	.openapi('QuickLog');

export const QuickLogList = z.object({ quickLogs: z.array(QuickLog) }).openapi('QuickLogList');

export const ExecuteResponse = z
	.object({
		ids: z.array(z.string()).openapi({ description: 'Ids of the logged activity events.' }),
		doses: z.array(
			z.object({
				doseId: z.string(),
				medicationId: z.string(),
				companionId: z.string(),
				completedReminderId: z.string().nullable()
			})
		),
		skipped: z.array(
			z.object({
				itemId: z.string(),
				reason: z.enum([
					'alreadyGiven',
					'ended',
					'beforeStart',
					'notFound',
					'notTargeted',
					'caretaker',
					'speciesNotAllowed',
					'notAllowed'
				])
			})
		)
	})
	.openapi('ExecuteResponse');

export const HealthEventType = z
	.enum(['vet_visit', 'vaccination', 'medication', 'procedure', 'other', 'incident'])
	.openapi('HealthEventType');

export const IncidentSeverity = z.enum(['mild', 'moderate', 'severe']).openapi('IncidentSeverity');

export const HealthRequest = z
	.object({
		companionId: z.string().min(1),
		type: HealthEventType,
		title: z.string().min(1).max(MAX_NOTE_LEN),
		notes: z.string().max(MAX_NOTE_LEN).optional(),
		occurredAt: z.string().optional().openapi({
			format: 'date-time',
			description: 'ISO 8601. Defaults to now; may be old, not far future.'
		}),
		vetName: z.string().max(MAX_NOTE_LEN).optional(),
		vetClinic: z.string().max(MAX_NOTE_LEN).optional(),
		severity: IncidentSeverity.optional().openapi({
			description: 'Only for type "incident".'
		})
	})
	.strict()
	.openapi('HealthRequest');

export const HealthEvent = z
	.object({
		id: z.string(),
		companionId: z.string(),
		type: HealthEventType,
		title: z.string(),
		notes: z.string().nullable(),
		occurredAt: z.string(),
		vetName: z.string().nullable(),
		vetClinic: z.string().nullable(),
		severity: IncidentSeverity.nullable().openapi({ description: 'Incidents only.' }),
		resolvedAt: z.string().nullable().openapi({
			format: 'date-time',
			description: 'Incidents only; null while the incident is ongoing.'
		})
	})
	.openapi('HealthEvent');

export const HealthList = z
	.object({ events: z.array(HealthEvent), hasMore: z.boolean() })
	.openapi('HealthList');

export const HealthWriteResponse = z
	.object({ id: z.string(), companionId: z.string() })
	.openapi('HealthWriteResponse');

export const IncidentUpdate = z
	.object({
		id: z.string(),
		incidentId: z.string(),
		body: z.string(),
		severity: IncidentSeverity.nullable(),
		occurredAt: z.string().openapi({ format: 'date-time' }),
		createdAt: z.string().openapi({ format: 'date-time' })
	})
	.openapi('IncidentUpdate');

export const IncidentUpdateRequest = z
	.object({
		body: z.string().min(1).max(MAX_NOTE_LEN),
		severity: IncidentSeverity.optional(),
		occurredAt: z.string().optional().openapi({
			format: 'date-time',
			description: 'ISO 8601. Defaults to now.'
		})
	})
	.strict()
	.openapi('IncidentUpdateRequest');

export const IncidentUpdatePatch = z
	.object({
		body: z.string().min(1).max(MAX_NOTE_LEN).optional(),
		severity: IncidentSeverity.nullable().optional().openapi({
			description: 'Omit to keep, null to clear.'
		}),
		occurredAt: z.string().optional().openapi({
			format: 'date-time',
			description: 'ISO 8601. Omit to keep.'
		})
	})
	.strict()
	.openapi('IncidentUpdatePatch');

export const IncidentUpdateList = z
	.object({ updates: z.array(IncidentUpdate) })
	.openapi('IncidentUpdateList');

export const IncidentLink = z
	.object({
		id: z.string(),
		type: HealthEventType,
		title: z.string(),
		notes: z.string().nullable(),
		occurredAt: z.string().openapi({ format: 'date-time' }),
		vetName: z.string().nullable(),
		vetClinic: z.string().nullable()
	})
	.openapi('IncidentLink');

export const IncidentLinkList = z
	.object({ links: z.array(IncidentLink) })
	.openapi('IncidentLinkList');

export const IncidentLinkRequest = z
	.object({ healthEventId: z.string().min(1) })
	.strict()
	.openapi('IncidentLinkRequest');

export const IncidentLinkResponse = z
	.object({ incidentId: z.string(), healthEventId: z.string() })
	.openapi('IncidentLinkResponse');

export const IncidentResolveRequest = z
	.object({
		resolvedAt: z.string().nullable().optional().openapi({
			format: 'date-time',
			description: 'ISO 8601. Omit for now; null reopens the incident.'
		})
	})
	.strict()
	.openapi('IncidentResolveRequest');

export const Note = z
	.object({
		id: z.string(),
		companionId: z.string(),
		title: z.string(),
		body: z.string(),
		tags: z.array(z.string()),
		pinned: z.boolean(),
		sharedWithCaretakers: z.boolean(),
		createdAt: z.string(),
		updatedAt: z.string(),
		updatedBy: z.string().nullable().openapi({ description: 'User id; resolve via /api/users.' })
	})
	.openapi('Note');

export const NoteList = z
	.object({ notes: z.array(Note), hasMore: z.boolean() })
	.openapi('NoteList');
export const NoteWriteResponse = z
	.object({ id: z.string(), companionId: z.string() })
	.openapi('NoteWriteResponse');

// Shape only. The title is trimmed before its length check so the cap matches
// the form. The single-line title rule and tag normalization run in
// validateNewNote/validateNotePatch (#lib/notes), shared with the form actions.
export const NoteCreate = z
	.object({
		companionId: z.string().min(1),
		title: z
			.string()
			.trim()
			.max(NOTE_TITLE_MAX_LEN)
			.openapi({ description: 'Single line, 1-200 characters after trimming.' }),
		body: z.string().max(NOTE_BODY_MAX_LEN).optional().openapi({ description: 'Markdown.' }),
		tags: z.array(z.string()).max(NOTE_MAX_TAGS).optional().openapi({
			description: 'Lowercased, whitespace-collapsed, de-duplicated. Each 1-32 characters.'
		}),
		pinned: z.boolean().optional(),
		sharedWithCaretakers: z.boolean().optional()
	})
	.strict()
	.openapi('NoteCreate', {
		example: {
			companionId: 'companion-id-here',
			title: 'Commands',
			body: '- sit',
			tags: ['training']
		}
	});

export const NoteUpdate = z
	.object({
		title: z.string().trim().max(NOTE_TITLE_MAX_LEN).optional(),
		body: z.string().max(NOTE_BODY_MAX_LEN).optional(),
		tags: z.array(z.string()).max(NOTE_MAX_TAGS).optional().openapi({
			description: 'Replaces the whole tag set when present.'
		}),
		pinned: z.boolean().optional(),
		sharedWithCaretakers: z.boolean().optional()
	})
	.strict()
	.openapi('NoteUpdate');

export const WeightUnit = z.enum(WEIGHT_UNITS).openapi('WeightUnit');

export const WeightRequest = z
	.object({
		companionId: z.string().min(1),
		weight: z.number().positive(),
		unit: WeightUnit,
		notes: z.string().max(MAX_NOTE_LEN).optional(),
		recordedAt: z.string().optional().openapi({
			format: 'date-time',
			description: 'ISO 8601. Defaults to now; may be old, not far future.'
		})
	})
	.strict()
	.openapi('WeightRequest');

export const WeightEntry = z
	.object({
		id: z.string(),
		companionId: z.string(),
		weight: z.number(),
		unit: WeightUnit,
		notes: z.string().nullable(),
		recordedAt: z.string()
	})
	.openapi('WeightEntry');

export const WeightList = z
	.object({ entries: z.array(WeightEntry), hasMore: z.boolean() })
	.openapi('WeightList');
export const WeightWriteResponse = z
	.object({ id: z.string(), companionId: z.string() })
	.openapi('WeightWriteResponse');

export const ReminderType = z
	.enum(['vet', 'medication', 'vaccination', 'grooming', 'other'])
	.openapi('ReminderType');

export const Reminder = z
	.object({
		id: z.string(),
		companionId: z.string(),
		title: z.string(),
		description: z.string().nullable(),
		type: ReminderType,
		dueAt: z.string(),
		isRecurring: z.boolean(),
		completedAt: z.string().nullable(),
		outcome: z.enum(['completed', 'skipped']).nullable(),
		seriesId: z.string().nullable(),
		leadDays: z.array(z.number().int()),
		medicationId: z.string().nullable()
	})
	.openapi('Reminder');

export const ReminderList = z
	.object({ reminders: z.array(Reminder), hasMore: z.boolean() })
	.openapi('ReminderList');

export const CompleteResponse = z
	.object({
		id: z.string(),
		completedAt: z.string(),
		nextReminderId: z.string().nullable()
	})
	.openapi('CompleteResponse');

export const SkipResponse = z
	.object({
		id: z.string(),
		skippedAt: z.string(),
		nextReminderId: z.string().nullable()
	})
	.openapi('SkipResponse');

export const Shift = z
	.object({
		id: z.string(),
		userId: z.string(),
		startAt: z.string(),
		endAt: z.string(),
		notes: z.string().nullable()
	})
	.openapi('Shift');

export const ShiftList = z
	.object({ shifts: z.array(Shift), hasMore: z.boolean() })
	.openapi('ShiftList');

export const User = z
	.object({
		id: z.string(),
		username: z.string().optional().openapi({ description: 'Omitted for member-scoped tokens.' }),
		displayName: z.string(),
		role: z.enum(['admin', 'member', 'caretaker']),
		isActive: z.boolean()
	})
	.openapi('User');

export const UserList = z
	.object({ users: z.array(User), hasMore: z.boolean() })
	.openapi('UserList');

// Drift-guard only: mirrors toApiUserPublic's reduced shape (no `username`),
// returned to member-scoped tokens from GET /api/users.
export const UserPublic = z
	.object({
		id: z.string(),
		displayName: z.string(),
		role: z.enum(['admin', 'member', 'caretaker']),
		isActive: z.boolean()
	})
	.openapi('UserPublic');

// Write-scope tokens get only id/companionId/name/active/nextDueAt (via
// toApiMedicationMinimal); the fields they omit are optional here.
export const Medication = z
	.object({
		id: z.string(),
		companionId: z.string(),
		name: z.string(),
		active: z.boolean(),
		nextDueAt: z.string().nullable(),
		dose: z.string().nullable().optional(),
		instructions: z.string().nullable().optional(),
		startedOn: z.string().optional().openapi({ description: 'YYYY-MM-DD, local date.' }),
		endedOn: z
			.string()
			.nullable()
			.optional()
			.openapi({ description: 'YYYY-MM-DD, inclusive: active through this day.' }),
		lastGiven: z.object({ at: z.string(), by: z.string().nullable() }).nullable().optional()
	})
	.openapi('Medication');

export const MedicationList = z
	.object({ medications: z.array(Medication) })
	.openapi('MedicationList');

export const MedicationDoseRequest = z
	.object({
		givenAt: z.string().optional().openapi({
			description: 'ISO 8601 timestamp the dose was given. Defaults to now.'
		}),
		note: z.string().max(MAX_NOTE_LEN).optional()
	})
	.openapi('MedicationDoseRequest');

export const MedicationDoseResponse = z
	.object({ doseId: z.string(), completedReminderId: z.string().nullable() })
	.openapi('MedicationDoseResponse');
