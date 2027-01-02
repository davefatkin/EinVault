import { fail, redirect } from '@sveltejs/kit';
import type { PageServerLoad, Actions } from './$types';
import { t, type Locale } from '#lib/i18n/index.js';
import { db, schema } from '#lib/server/db/index.js';
import { eq, and, gt, isNull, desc } from 'drizzle-orm';
import { generateId } from '#lib/server/utils.js';
import { exceedsLen, parseReminderType, parseRecurrence } from '#lib/server/validation.js';
import { MAX_NOTE_LEN } from '#lib/textLimits.js';
import {
	completeReminder,
	pruneCompletedOneOffs,
	reopenOccurrence,
	skipReminder
} from '#lib/server/reminders.js';
import { validateLeadDays } from '#lib/reminderLeadTimes.js';
import { reminderLogEventUrl } from '#lib/health.js';
import { getMedication } from '#lib/server/medications.js';
import { restoreDoseStock } from '#lib/server/supplies.js';
import { isMedicationActive } from '#lib/medications.js';
import { localDateISO } from '#lib/date.js';

const LEAD_ERROR_KEYS = {
	invalid: 'error.invalidLeadDays',
	tooMany: 'error.tooManyLeadDays',
	tooLong: 'error.leadDaysTooLong'
} as const;

/**
 * The checks for a medication a reminder is about to be linked to: same
 * companion, still active, and the due date not after its last day.
 */
async function checkNewLink(
	companionId: string,
	medicationId: string,
	dueAt: Date,
	locale: Locale
) {
	const medication = await getMedication(companionId, medicationId);
	if (!medication) return fail(404, { error: t(locale, 'error.medicationNotFound') });
	if (!isMedicationActive(medication.endedOn, localDateISO()))
		return fail(400, { error: t(locale, 'error.medicationEnded') });
	if (medication.endedOn && localDateISO(dueAt) > medication.endedOn)
		return fail(400, { error: t(locale, 'error.reminderAfterMedicationEnd') });
	return null;
}

export const load: PageServerLoad = async ({ params, locals, parent }) => {
	if (!locals.user) redirect(302, '/auth/login');
	const { companion } = await parent();

	const reminders = await db.query.reminders.findMany({
		where: eq(schema.reminders.companionId, params.companionId),
		orderBy: (r, { asc }) => [asc(r.dueAt)],
		with: {
			logger: { columns: { displayName: true } },
			completer: { columns: { displayName: true } },
			// A dose reminder links back to its medication.
			medication: {
				columns: { id: true, name: true, doseUnits: true },
				with: { supply: { columns: { name: true, kind: true, unit: true } } }
			}
		}
	});

	// The picker offers active medications, plus any ended one an open reminder
	// still points at so saving that reminder never unlinks it silently.
	const linkedOpen = new Set(
		reminders.filter((r) => !r.completedAt && r.medicationId).map((r) => r.medicationId)
	);
	const today = localDateISO();
	const medicationOptions = (
		await db
			.select({
				id: schema.medications.id,
				name: schema.medications.name,
				dose: schema.medications.dose,
				endedOn: schema.medications.endedOn
			})
			.from(schema.medications)
			.where(eq(schema.medications.companionId, params.companionId))
	)
		.map((m) => ({
			id: m.id,
			name: m.name,
			dose: m.dose,
			ended: !isMedicationActive(m.endedOn, today)
		}))
		.filter((m) => !m.ended || linkedOpen.has(m.id))
		.sort((a, b) => a.name.localeCompare(b.name));

	return {
		companion,
		reminders,
		medicationOptions,
		defaultRecurrenceUnit: locals.user.defaultRecurrenceUnit ?? null
	};
};

export const actions: Actions = {
	add: async ({ request, params, locals }) => {
		if (!locals.user) return fail(401, { error: t(locals.locale, 'error.unauthorized') });
		const data = await request.formData();
		const title = String(data.get('title') ?? '').trim();
		const description = String(data.get('description') ?? '').trim() || null;
		const type = parseReminderType(String(data.get('type') ?? ''));
		const dueAt = new Date(String(data.get('dueAt') ?? ''));
		const isRecurring = data.get('isRecurring') === 'on';

		if (!title) return fail(400, { error: t(locals.locale, 'error.titleRequired') });
		if (exceedsLen(description, MAX_NOTE_LEN))
			return fail(400, { error: t(locals.locale, 'error.noteTooLong', { max: MAX_NOTE_LEN }) });
		if (isNaN(dueAt.getTime()))
			return fail(400, { error: t(locals.locale, 'error.validDueDateRequired') });

		const recurrence = isRecurring ? parseRecurrence(data, dueAt) : null;
		if (isRecurring && !recurrence)
			return fail(400, { error: t(locals.locale, 'error.invalidRecurrence') });

		const leads = validateLeadDays(
			String(data.get('notifyLeadDays') ?? ''),
			recurrence ? { unit: recurrence.unit, interval: recurrence.interval } : null
		);
		if (!leads.ok) return fail(400, { error: t(locals.locale, LEAD_ERROR_KEYS[leads.reason]) });

		// Only a Medication reminder keeps a link.
		const submitted = String(data.get('medicationId') ?? '').trim() || null;
		const medicationId = type === 'medication' ? submitted : null;
		if (medicationId) {
			const refused = await checkNewLink(params.companionId, medicationId, dueAt, locals.locale);
			if (refused) return refused;
		}

		const id = generateId(15);
		await db.insert(schema.reminders).values({
			id,
			companionId: params.companionId,
			title,
			description,
			type,
			dueAt,
			isRecurring,
			recurrenceUnit: recurrence?.unit ?? null,
			recurrenceInterval: recurrence?.interval ?? null,
			recurrenceAnchor: recurrence?.anchor ?? null,
			recurrenceAnchorValue: recurrence?.anchorValue ?? null,
			seriesId: isRecurring ? id : null,
			notifyLeadDays: leads.value,
			leadArmedAt: leads.value ? new Date() : null,
			medicationId,
			loggedBy: locals.user.id
		});

		if (medicationId && data.get('returnTo') === 'medication')
			redirect(303, `/${params.companionId}/medications/${medicationId}`);
		return { success: true };
	},

	update: async ({ request, params, locals }) => {
		if (!locals.user) return fail(401, { error: t(locals.locale, 'error.unauthorized') });
		const data = await request.formData();
		const id = String(data.get('id') ?? '');
		const title = String(data.get('title') ?? '').trim();
		const description = String(data.get('description') ?? '').trim() || null;
		const type = parseReminderType(String(data.get('type') ?? ''));
		const dueAt = new Date(String(data.get('dueAt') ?? ''));
		const isRecurring = data.get('isRecurring') === 'on';

		if (!id) return fail(400, { error: t(locals.locale, 'error.missingId') });
		if (!title) return fail(400, { error: t(locals.locale, 'error.titleRequired') });
		if (exceedsLen(description, MAX_NOTE_LEN))
			return fail(400, { error: t(locals.locale, 'error.noteTooLong', { max: MAX_NOTE_LEN }) });
		if (isNaN(dueAt.getTime()))
			return fail(400, { error: t(locals.locale, 'error.validDueDateRequired') });

		const recurrence = isRecurring ? parseRecurrence(data, dueAt) : null;
		if (isRecurring && !recurrence)
			return fail(400, { error: t(locals.locale, 'error.invalidRecurrence') });

		const existing = await db.query.reminders.findFirst({
			where: and(eq(schema.reminders.id, id), eq(schema.reminders.companionId, params.companionId)),
			columns: {
				id: true,
				dueAt: true,
				notifyLeadDays: true,
				medicationId: true,
				completedAt: true
			}
		});
		if (!existing) return fail(404, { error: t(locals.locale, 'error.reminderNotFound') });

		// Only touch lead times when the form sends the field; an empty value clears them.
		// Re-arm only when the due date or the lead list actually changes.
		const leadFields: { notifyLeadDays?: string | null; leadArmedAt?: Date | null } = {};
		let nextLeads = existing.notifyLeadDays;
		if (data.has('notifyLeadDays')) {
			const leads = validateLeadDays(
				String(data.get('notifyLeadDays') ?? ''),
				recurrence ? { unit: recurrence.unit, interval: recurrence.interval } : null
			);
			if (!leads.ok) return fail(400, { error: t(locals.locale, LEAD_ERROR_KEYS[leads.reason]) });
			nextLeads = leads.value;
			leadFields.notifyLeadDays = leads.value;
		}
		// The datetime-local input drops seconds, so compare at minute precision.
		const dueChanged =
			Math.floor(existing.dueAt.getTime() / 60_000) !== Math.floor(dueAt.getTime() / 60_000);

		// A completed occurrence keeps its link: its dose, if any, belongs to it.
		// Otherwise an unchanged link stays whatever the type; any other link is
		// stored only for a Medication reminder, after the same checks as add.
		const submitted = String(data.get('medicationId') ?? '').trim() || null;
		let medicationId = existing.medicationId;
		// A form that omits the field leaves the link alone; an empty value clears it.
		if (!existing.completedAt && data.has('medicationId') && submitted !== existing.medicationId) {
			medicationId = type === 'medication' ? submitted : null;
			if (medicationId) {
				const refused = await checkNewLink(params.companionId, medicationId, dueAt, locals.locale);
				if (refused) return refused;
			}
		}

		// A dose reminder can't move past its medication's last day (same rule as add).
		if (dueChanged && existing.medicationId && medicationId === existing.medicationId) {
			const medication = await getMedication(params.companionId, existing.medicationId);
			if (medication?.endedOn && localDateISO(dueAt) > medication.endedOn)
				return fail(400, { error: t(locals.locale, 'error.reminderAfterMedicationEnd') });
		}
		if (dueChanged || nextLeads !== existing.notifyLeadDays) {
			leadFields.leadArmedAt = nextLeads ? new Date() : null;
		}

		await db
			.update(schema.reminders)
			.set({
				...leadFields,
				title,
				description,
				type,
				dueAt,
				isRecurring,
				recurrenceUnit: recurrence?.unit ?? null,
				recurrenceInterval: recurrence?.interval ?? null,
				recurrenceAnchor: recurrence?.anchor ?? null,
				recurrenceAnchorValue: recurrence?.anchorValue ?? null,
				medicationId
			})
			.where(eq(schema.reminders.id, id));

		return { updateSuccess: true };
	},

	complete: async ({ request, params, locals }) => {
		if (!locals.user) return fail(401, { error: t(locals.locale, 'error.unauthorized') });
		const data = await request.formData();
		const id = String(data.get('id') ?? '');
		const andEvent = data.get('andEvent') === '1';

		const existing = await db.query.reminders.findFirst({
			where: and(eq(schema.reminders.id, id), eq(schema.reminders.companionId, params.companionId))
		});
		if (!existing) return fail(404, { error: t(locals.locale, 'error.reminderNotFound') });

		completeReminder(existing, locals.user.id);

		// Prune completed non-recurring reminders completed more than 30 days ago
		pruneCompletedOneOffs(params.companionId);

		const logEventUrl = andEvent ? reminderLogEventUrl(existing) : null;
		if (logEventUrl) redirect(303, logEventUrl);

		return { completeSuccess: true };
	},

	skip: async ({ request, params, locals }) => {
		if (!locals.user) return fail(401, { error: t(locals.locale, 'error.unauthorized') });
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

	restore: async ({ request, params, locals }) => {
		if (!locals.user) return fail(401, { error: t(locals.locale, 'error.unauthorized') });
		const data = await request.formData();
		const id = String(data.get('id') ?? '');
		if (!id) return fail(400, { error: t(locals.locale, 'error.missingId') });

		const existing = await db.query.reminders.findFirst({
			where: and(eq(schema.reminders.id, id), eq(schema.reminders.companionId, params.companionId))
		});
		if (!existing) return fail(404, { error: t(locals.locale, 'error.reminderNotFound') });

		const outcome = db.transaction(
			(tx) => {
				// The current link of the later open occurrence (the one deleted below),
				// including none, moves back to the reopened row.
				const later = existing.isRecurring
					? tx
							.select({ medicationId: schema.reminders.medicationId })
							.from(schema.reminders)
							.where(
								and(
									eq(schema.reminders.seriesId, existing.seriesId ?? existing.id),
									isNull(schema.reminders.completedAt),
									gt(schema.reminders.dueAt, existing.dueAt)
								)
							)
							.orderBy(desc(schema.reminders.dueAt))
							.limit(1)
							.get()
					: undefined;
				const carried = later ? later.medicationId : existing.medicationId;

				// An ended medication never gets an open reminder back (R1).
				if (carried) {
					const medication = tx
						.select({ endedOn: schema.medications.endedOn })
						.from(schema.medications)
						.where(eq(schema.medications.id, carried))
						.get();
					if (medication && !isMedicationActive(medication.endedOn, localDateISO()))
						return 'ended' as const;
				}

				// Undoing a completion undoes its dose and puts its supply use back.
				// Doses of later occurrences deleted below were really given: they
				// stay, unlinked by the FK, and so does their stock use.
				const doseIds = tx
					.select({ id: schema.medicationDoses.id })
					.from(schema.medicationDoses)
					.where(eq(schema.medicationDoses.reminderId, id))
					.all()
					.map((d) => d.id);
				restoreDoseStock(tx, doseIds);
				tx.delete(schema.medicationDoses).where(eq(schema.medicationDoses.reminderId, id)).run();

				reopenOccurrence(tx, existing);
				if (carried !== existing.medicationId)
					tx.update(schema.reminders)
						.set({ medicationId: carried })
						.where(eq(schema.reminders.id, id))
						.run();
				return 'restored' as const;
			},
			{ behavior: 'immediate' }
		);
		if (outcome === 'ended') return fail(400, { error: t(locals.locale, 'error.medicationEnded') });

		return { restoreSuccess: true };
	},

	delete: async ({ request, params, locals }) => {
		if (!locals.user) return fail(401, { error: t(locals.locale, 'error.unauthorized') });
		const data = await request.formData();
		const id = String(data.get('id') ?? '');

		const existing = await db.query.reminders.findFirst({
			where: and(eq(schema.reminders.id, id), eq(schema.reminders.companionId, params.companionId)),
			columns: { id: true }
		});
		if (!existing) return fail(404, { error: t(locals.locale, 'error.reminderNotFound') });

		await db.delete(schema.reminders).where(eq(schema.reminders.id, id));
		return { deleteSuccess: true };
	}
};
