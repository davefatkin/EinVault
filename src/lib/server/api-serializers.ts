import type {
	companions,
	dailyEvents,
	journalEntries,
	healthEvents,
	healthEventUpdates,
	weightEntries,
	reminders,
	caretakerShifts,
	users
} from '#lib/server/db/schema.js';
import { parseLeadDays } from '#lib/reminderLeadTimes.js';
import type { NoteWithTags } from '#lib/server/notes.js';
import type { LinkedEvent } from '#lib/incidents.js';
import type { QuickLogButton } from '#lib/server/quick-logs.js';
import type { MedicationSummary } from '#lib/medications.js';

type CompanionRow = typeof companions.$inferSelect;
type DailyEventRow = typeof dailyEvents.$inferSelect;
type JournalEntryRow = typeof journalEntries.$inferSelect;
type HealthEventRow = typeof healthEvents.$inferSelect;
type IncidentUpdateRow = typeof healthEventUpdates.$inferSelect;
type WeightEntryRow = typeof weightEntries.$inferSelect;
type ReminderRow = typeof reminders.$inferSelect;
type CaretakerShiftRow = typeof caretakerShifts.$inferSelect;
type UserRow = typeof users.$inferSelect;

// Convention: every /api/* handler that returns a model builds its JSON here,
// never inline, so each model has one default-deny serializer.

// Public shape for a quick log over the API (discovery for the execute route).
// Drops the UI-only fields (rememberAlso, prefillCompanionIds).
// `items` lists the whole routine in order. Top-level type, durationMinutes,
// subtypes and note mirror the first activity item for older clients.
export function toApiQuickLog(b: QuickLogButton) {
	return {
		id: b.id,
		name: b.name,
		type: b.type,
		durationMinutes: b.durationMinutes,
		subtypes: b.subtypes,
		note: b.note,
		items: b.items.map((i) =>
			i.kind === 'activity'
				? {
						id: i.id,
						position: i.position,
						kind: 'activity' as const,
						type: i.type,
						customActivityId: i.customActivityId,
						subtypes: i.subtypes,
						durationMinutes: i.durationMinutes,
						note: i.note
					}
				: {
						id: i.id,
						position: i.position,
						kind: 'dose' as const,
						medicationId: i.medicationId,
						medicationName: i.medicationName,
						companionId: i.companionId
					}
		),
		companionIds: b.companionIds
	};
}

// Public shape for a logged daily event (read-back via GET /api/logs).
export function toApiDailyEvent(row: DailyEventRow) {
	return {
		id: row.id,
		companionId: row.companionId,
		type: row.type,
		notes: row.notes,
		durationMinutes: row.durationMinutes,
		subtypes: row.subtypes,
		loggedAt: row.loggedAt,
		eventGroupId: row.eventGroupId,
		customActivityId: row.customActivityId
	};
}

// Public shape for a journal entry (read-back via GET /api/journal).
export function toApiJournalEntry(row: JournalEntryRow) {
	return {
		id: row.id,
		companionId: row.companionId,
		date: row.date,
		body: row.body,
		mood: row.mood,
		updatedAt: row.updatedAt
	};
}

// Public shape for a health event (read-back via GET /api/health-events). Omits the
// internal loggedBy/createdAt plumbing, matching the daily-event convention.
export function toApiHealthEvent(row: HealthEventRow) {
	return {
		id: row.id,
		companionId: row.companionId,
		type: row.type,
		title: row.title,
		notes: row.notes,
		occurredAt: row.occurredAt,
		vetName: row.vetName,
		vetClinic: row.vetClinic,
		severity: row.severity,
		resolvedAt: row.resolvedAt
	};
}

// Public shape for an incident update. loggedBy stays internal.
export function toApiIncidentUpdate(row: IncidentUpdateRow) {
	return {
		id: row.id,
		incidentId: row.healthEventId,
		body: row.body,
		severity: row.severity,
		occurredAt: row.occurredAt,
		createdAt: row.createdAt
	};
}

// A health event linked to an incident (listLinkedEvents row).
export function toApiIncidentLink(row: LinkedEvent) {
	return {
		id: row.id,
		type: row.type,
		title: row.title,
		notes: row.notes,
		occurredAt: row.occurredAt,
		vetName: row.vetName,
		vetClinic: row.vetClinic
	};
}

// Public shape for a weight entry (read-back via GET /api/weight).
export function toApiWeightEntry(row: WeightEntryRow) {
	return {
		id: row.id,
		companionId: row.companionId,
		weight: row.weight,
		unit: row.unit,
		notes: row.notes,
		recordedAt: row.recordedAt
	};
}

// Public JSON shape for a companion over the Bearer-token API. Every API
// endpoint returning companion data goes through here so the payload is
// default-deny: a new column on the companions table is NOT exposed until it
// is added below. The avatar* storage columns are omitted entirely: they are
// internal storage plumbing, and /api/avatars is session-gated so a token
// holder can't fetch the image anyway.
// `sitterNotes` feeds the deprecated notesForSitter field (shared notes as
// markdown, from sharedNotesMarkdown). The DB column is always NULL since #310.
// `medicationSchedule` feeds the deprecated alias (active medications as
// markdown lines, from medicationScheduleMarkdown); the column is cleared.
export function toApiCompanion(
	row: CompanionRow,
	sitterNotes: string | null = null,
	medicationSchedule: string | null = null
) {
	return {
		id: row.id,
		name: row.name,
		species: row.species,
		breed: row.breed,
		dob: row.dob,
		dobApproximate: row.dobApproximate,
		homecomingDate: row.homecomingDate,
		sex: row.sex,
		weightUnit: row.weightUnit,
		microchip: row.microchip,
		bio: row.bio,
		feedingSchedule: row.feedingSchedule,
		walkSchedule: row.walkSchedule,
		medicationSchedule,
		emergencyContactName: row.emergencyContactName,
		emergencyContactPhone: row.emergencyContactPhone,
		vetName: row.vetName,
		vetPhone: row.vetPhone,
		vetClinic: row.vetClinic,
		notesForSitter: sitterNotes,
		isActive: row.isActive,
		archivedAt: row.archivedAt,
		archiveNote: row.archiveNote,
		createdAt: row.createdAt
	};
}

// Public shape for a reminder (list via GET /api/reminders). Omits the internal
// recurrence-engine columns (anchor/interval/unit) and loggedBy/completedBy.
export function toApiReminder(row: ReminderRow) {
	return {
		id: row.id,
		companionId: row.companionId,
		title: row.title,
		description: row.description,
		type: row.type,
		dueAt: row.dueAt,
		isRecurring: row.isRecurring,
		completedAt: row.completedAt,
		outcome: row.outcome,
		seriesId: row.seriesId,
		leadDays: parseLeadDays(row.notifyLeadDays),
		medicationId: row.medicationId
	};
}

// Minimal companion shape for `write`-scoped tokens (log-only devices): just
// enough to target a log, WITHOUT the PII (microchip, emergency/vet contacts,
// notesForSitter) that a lifted button token has no need to read.
export function toApiCompanionMinimal(row: CompanionRow) {
	return {
		id: row.id,
		name: row.name,
		species: row.species,
		isActive: row.isActive
	};
}

// Public shape for a caretaker shift (GET /api/shifts). Exposes who + when;
// clients resolve the caretaker's name via GET /api/users.
export function toApiShift(row: CaretakerShiftRow) {
	return {
		id: row.id,
		userId: row.userId,
		startAt: row.startAt,
		endAt: row.endAt,
		notes: row.notes
	};
}

// Public shape for a user (GET /api/users). STRICT default-deny: only the
// roster fields. Never expose password hash, TOTP secrets, OIDC identifiers,
// email/phone, calendar-feed token, avatar storage keys, ntfy topic, or any
// per-user setting. Adding a users column does NOT expose it until it is added
// here AND the drift test is updated.
export function toApiUser(row: UserRow) {
	return {
		id: row.id,
		username: row.username,
		displayName: row.displayName,
		role: row.role,
		isActive: row.isActive
	};
}

// Reduced user shape for member-scoped tokens: drops `username` (the login
// identifier) so a member can't harvest logins. Admins/caretaker-self use the
// full toApiUser. Default-deny like every serializer here.
export function toApiUserPublic(row: UserRow) {
	return {
		id: row.id,
		displayName: row.displayName,
		role: row.role,
		isActive: row.isActive
	};
}

// Public shape for a note (GET /api/notes). Drops loggedBy per the serializer
// convention; updatedBy stays because "last edited by" is part of the feature.
export function toApiNote(row: NoteWithTags) {
	return {
		id: row.id,
		companionId: row.companionId,
		title: row.title,
		body: row.body,
		tags: row.tags,
		pinned: row.pinned,
		sharedWithCaretakers: row.sharedWithCaretakers,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
		updatedBy: row.updatedBy
	};
}

// Public shape for a medication (GET /api/medications). The recurrence-engine
// details of linked reminders stay internal; nextDueAt is enough for a device.
export function toApiMedication(m: MedicationSummary) {
	return {
		...toApiMedicationMinimal(m),
		dose: m.dose,
		instructions: m.instructions,
		startedOn: m.startedOn,
		endedOn: m.endedOn,
		lastGiven: m.lastGiven ? { at: m.lastGiven.at, by: m.lastGiven.by?.displayName ?? null } : null
	};
}

// Minimal medication shape for `write`-scoped tokens (log-only devices): just
// enough to find the id for POST /api/medications/{id}/doses, like
// toApiCompanionMinimal. No dose, instructions, or who gave the last dose.
export function toApiMedicationMinimal(m: MedicationSummary) {
	return {
		id: m.id,
		companionId: m.companionId,
		name: m.name,
		active: m.active,
		nextDueAt: m.nextDueAt
	};
}
