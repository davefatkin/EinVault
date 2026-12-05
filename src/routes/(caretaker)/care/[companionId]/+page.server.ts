import { error, fail } from '@sveltejs/kit';
import type { PageServerLoad, Actions } from './$types';
import { t, type Locale } from '#lib/i18n/index.js';
import type { MessageKey } from '#lib/i18n/en.js';
import { db, schema } from '#lib/server/db/index.js';
import { eq, and, ne, gte, isNull } from 'drizzle-orm';
import { getShiftStatus } from '#lib/server/shifts.js';
import { completeReminder, skipReminder } from '#lib/server/reminders.js';
import { listQuickLogButtons } from '#lib/server/quick-logs.js';
import { handleQuickLogExecute, handleQuickLogUndo } from '#lib/server/quick-log-actions.js';
import { listSharedNotes } from '#lib/server/notes.js';
import { listOpenIncidents } from '#lib/server/incidents.js';
import { getMedication, listMedicationSummaries, logDose } from '#lib/server/medications.js';
import { givenResult, handleUndoDose } from '#lib/server/medication-actions.js';
import { caretakerMedicationCaps } from '#lib/medications.js';

// Actions need their own assignment + shift + active-companion gate: the
// load()'s assignment check does not protect POSTs, so without this an
// on-shift caretaker could act on companions they are not assigned to.
async function caretakerActionGuard(
	userId: string,
	companionId: string,
	locale: Locale,
	shiftErrorKey: MessageKey
) {
	const assigned = await db.query.companionCaretakers.findFirst({
		where: and(
			eq(schema.companionCaretakers.userId, userId),
			eq(schema.companionCaretakers.companionId, companionId)
		)
	});
	if (!assigned) return fail(403, { error: t(locale, 'error.notAssignedToCompanion') });

	const { isOnShift } = await getShiftStatus(userId);
	if (!isOnShift) return fail(403, { error: t(locale, shiftErrorKey) });

	// An archived companion is read-only, even for an assigned caretaker on shift.
	const companion = await db.query.companions.findFirst({
		where: and(eq(schema.companions.id, companionId), eq(schema.companions.isActive, true)),
		columns: { id: true }
	});
	if (!companion) return fail(404, { error: t(locale, 'error.companionNotFound') });

	return null;
}

export const load: PageServerLoad = async ({ params, parent, locals }) => {
	const { companions, isOnShift } = await parent();
	if (!companions.find((c) => c.id === params.companionId)) {
		error(403, t(locals.locale, 'error.notAssignedToCompanion'));
	}

	const companion = await db.query.companions.findFirst({
		where: eq(schema.companions.id, params.companionId)
	});
	if (!companion) error(404, t(locals.locale, 'error.companionNotFound'));

	const todayStart = new Date();
	todayStart.setHours(0, 0, 0, 0);
	const todayActivity = isOnShift
		? await db.query.dailyEvents.findMany({
				where: and(
					eq(schema.dailyEvents.companionId, params.companionId),
					gte(schema.dailyEvents.loggedAt, todayStart)
				),
				orderBy: (d, { desc }) => [desc(d.loggedAt), desc(d.createdAt)],
				with: {
					logger: { columns: { displayName: true } },
					customActivity: {
						columns: { name: true, description: true, links: true, whereToDo: true }
					}
				}
			})
		: [];

	const latestWeight = await db.query.weightEntries.findFirst({
		where: eq(schema.weightEntries.companionId, params.companionId),
		orderBy: (w, { desc }) => [desc(w.recordedAt)]
	});

	const ownerUsers = await db.query.users.findMany({
		where: and(eq(schema.users.isActive, true), ne(schema.users.role, 'caretaker')),
		orderBy: (u, { asc }) => [asc(u.displayName)],
		columns: { id: true, displayName: true, phone: true, email: true }
	});

	const owners = ownerUsers.map((u) => ({
		id: u.id,
		displayName: u.displayName,
		phone: u.phone ?? null,
		email: u.email ?? null
	}));

	const now = new Date();
	if (!locals.user) error(401, t(locals.locale, 'error.unauthorized'));
	const [allReminders, upcomingShifts] = await Promise.all([
		db.query.reminders.findMany({
			where: and(
				eq(schema.reminders.companionId, params.companionId),
				isNull(schema.reminders.completedAt)
			),
			orderBy: (r, { asc }) => [asc(r.dueAt)],
			with: { logger: { columns: { displayName: true } } }
		}),
		db.query.caretakerShifts.findMany({
			where: and(
				eq(schema.caretakerShifts.userId, locals.user.id),
				gte(schema.caretakerShifts.endAt, now)
			),
			orderBy: (s, { asc }) => [asc(s.startAt)]
		})
	]);

	const upcomingReminders = allReminders
		.filter((r) => upcomingShifts.some((s) => r.dueAt >= s.startAt && r.dueAt <= s.endAt))
		.slice(0, 5);

	// Custom quick log buttons render only inside the shift gate.
	const quickLogButtons = isOnShift
		? await listQuickLogButtons({ id: locals.user.id, role: locals.user.role }, params.companionId)
		: [];

	return {
		companion,
		todayActivity,
		latestWeight: latestWeight ?? null,
		owners,
		upcomingReminders,
		quickLogButtons,
		// Shared notes are reference material: visible whenever the caretaker is
		// assigned, on or off shift (same as the old sitter-notes field before #310).
		sharedNotes: await listSharedNotes(params.companionId),
		// Open incidents show on or off shift, like the notes; adding to them
		// needs a shift.
		openIncidents: await listOpenIncidents([params.companionId]),
		// Active medications show on or off shift; "Given" needs a shift.
		medications: await listMedicationSummaries([params.companionId], { activeOnly: true }),
		medicationCaps: caretakerMedicationCaps(isOnShift)
	};
};

export const actions: Actions = {
	complete: async ({ request, params, locals }) => {
		if (!locals.user) return fail(401, { error: t(locals.locale, 'error.unauthorized') });

		const guard = await caretakerActionGuard(
			locals.user.id,
			params.companionId,
			locals.locale,
			'error.mustBeOnShiftToComplete'
		);
		if (guard) return guard;

		const data = await request.formData();
		const id = String(data.get('id') ?? '');

		const existing = await db.query.reminders.findFirst({
			where: and(eq(schema.reminders.id, id), eq(schema.reminders.companionId, params.companionId))
		});
		if (!existing) return fail(404, { error: t(locals.locale, 'error.reminderNotFound') });

		completeReminder(existing, locals.user.id);

		return { completeSuccess: true };
	},

	skip: async ({ request, params, locals }) => {
		if (!locals.user) return fail(401, { error: t(locals.locale, 'error.unauthorized') });

		const guard = await caretakerActionGuard(
			locals.user.id,
			params.companionId,
			locals.locale,
			'error.mustBeOnShiftToSkip'
		);
		if (guard) return guard;

		const data = await request.formData();
		const id = String(data.get('id') ?? '');

		const existing = await db.query.reminders.findFirst({
			where: and(eq(schema.reminders.id, id), eq(schema.reminders.companionId, params.companionId))
		});
		if (!existing) return fail(404, { error: t(locals.locale, 'error.reminderNotFound') });
		if (!existing.isRecurring)
			return fail(400, { error: t(locals.locale, 'error.cannotSkipNonRecurring') });

		skipReminder(existing, locals.user.id);

		return { skipSuccess: true };
	},

	// "Given" for a medication. logDose isn't companion-scoped, so besides the
	// guard (assignment, shift, active companion) this checks the medication
	// belongs to the companion and is still active.
	given: async ({ request, params, locals }) => {
		if (!locals.user) return fail(401, { error: t(locals.locale, 'error.unauthorized') });

		const guard = await caretakerActionGuard(
			locals.user.id,
			params.companionId,
			locals.locale,
			'error.mustBeOnShiftToLogDose'
		);
		if (guard) return guard;

		const data = await request.formData();
		const id = String(data.get('id') ?? '');
		const medication = id ? await getMedication(params.companionId, id) : undefined;
		if (!medication) return fail(404, { error: t(locals.locale, 'error.medicationNotFound') });

		return givenResult(medication.name, await logDose(medication.id, locals.user), locals.locale);
	},

	// Caretakers undo only their own dose, under the same checks as Given.
	undoDose: async ({ request, params, locals }) => {
		if (!locals.user) return fail(401, { error: t(locals.locale, 'error.unauthorized') });

		const guard = await caretakerActionGuard(
			locals.user.id,
			params.companionId,
			locals.locale,
			'error.mustBeOnShiftToUndoDose'
		);
		if (guard) return guard;

		return handleUndoDose(locals.user, params.companionId, await request.formData(), locals.locale);
	},

	executeQuickLog: async ({ request, locals }) => {
		if (!locals.user) return fail(401, { error: t(locals.locale, 'error.unauthorized') });
		return handleQuickLogExecute(locals.user, request, locals.locale);
	},

	// Same gate as undoDose; the run's own ids are scoped by handleQuickLogUndo.
	undoQuickLog: async ({ request, params, locals }) => {
		if (!locals.user) return fail(401, { error: t(locals.locale, 'error.unauthorized') });

		const guard = await caretakerActionGuard(
			locals.user.id,
			params.companionId,
			locals.locale,
			'error.noActiveShift'
		);
		if (guard) return guard;

		return handleQuickLogUndo(locals.user, request, locals.locale);
	}
};
