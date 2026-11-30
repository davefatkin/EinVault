import { and, eq, gt, gte, inArray, isNotNull } from 'drizzle-orm';
import { db, schema } from '#lib/server/db/index.js';
import { localDateISO } from '#lib/date.js';
import { isMedicationActive } from '#lib/medications.js';
import type { QuickLogRun } from '#lib/quickLogItems.js';
import { reopenOccurrence } from '#lib/server/reminders.js';
import { restoreDoseStock } from '#lib/server/supplies.js';

/** How long after logging something its author can still undo it. */
export const UNDO_GRACE_MS = 10 * 60 * 1000;

/**
 * Undo a dose the user just gave: put its supply use back and delete it, then
 * reopen the occurrence it completed. Only the user's own dose within the
 * grace period counts. The occurrence stays completed when the medication
 * has ended, someone else resolved it, the dose isn't linked to it, or a
 * later occurrence of its series is already resolved. Occurrences logDose
 * skipped as missed stay skipped. Returns whether the dose was undone.
 */
export function undoDoseEffects(
	user: { id: string },
	dose: { doseId: string; completedReminderId: string | null },
	now: Date = new Date()
): boolean {
	const since = new Date(now.getTime() - UNDO_GRACE_MS);
	return db.transaction(
		(tx) => {
			const row = tx
				.select({
					reminderId: schema.medicationDoses.reminderId,
					endedOn: schema.medications.endedOn
				})
				.from(schema.medicationDoses)
				.innerJoin(
					schema.medications,
					eq(schema.medications.id, schema.medicationDoses.medicationId)
				)
				.where(
					and(
						eq(schema.medicationDoses.id, dose.doseId),
						eq(schema.medicationDoses.givenBy, user.id),
						gte(schema.medicationDoses.createdAt, since)
					)
				)
				.get();
			if (!row) return false;
			restoreDoseStock(tx, [dose.doseId]);
			tx.delete(schema.medicationDoses).where(eq(schema.medicationDoses.id, dose.doseId)).run();

			const reminderId = dose.completedReminderId;
			if (!reminderId || row.reminderId !== reminderId) return true;
			if (!isMedicationActive(row.endedOn, localDateISO(now))) return true;
			const reminder = tx
				.select()
				.from(schema.reminders)
				.where(eq(schema.reminders.id, reminderId))
				.get();
			if (!reminder || reminder.outcome !== 'completed' || reminder.completedBy !== user.id)
				return true;
			const laterResolved = tx
				.select({ id: schema.reminders.id })
				.from(schema.reminders)
				.where(
					and(
						eq(schema.reminders.seriesId, reminder.seriesId ?? reminder.id),
						gt(schema.reminders.dueAt, reminder.dueAt),
						isNotNull(schema.reminders.completedAt)
					)
				)
				.get();
			if (!laterResolved) reopenOccurrence(tx, reminder);
			return true;
		},
		{ behavior: 'immediate' }
	);
}

/**
 * Undo a quick log run: delete its activity events and undo its doses, as far
 * as they are the user's own and inside the grace period. Safe to repeat:
 * what is already gone counts for nothing. Returns how many rows were undone.
 */
export function undoQuickLogRun(
	user: { id: string },
	run: QuickLogRun,
	now: Date = new Date()
): { undone: number } {
	const since = new Date(now.getTime() - UNDO_GRACE_MS);
	let undone = 0;
	if (run.eventIds.length > 0) {
		undone += db
			.delete(schema.dailyEvents)
			.where(
				and(
					inArray(schema.dailyEvents.id, run.eventIds),
					eq(schema.dailyEvents.loggedBy, user.id),
					gte(schema.dailyEvents.createdAt, since)
				)
			)
			.run().changes;
	}
	for (const dose of run.doses) {
		if (undoDoseEffects(user, dose, now)) undone++;
	}
	return { undone };
}
