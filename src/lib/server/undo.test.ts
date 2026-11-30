import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, schema } from '#lib/server/db/index.js';
import { localDateISO } from '#lib/date.js';
import { createMedication, logDose, type MedicationInput } from './medications';
import { createSupply } from './supplies';
import { skipReminder } from './reminders';
import { createQuickLog, executeQuickLog } from './quick-logs';
import { undoDoseEffects, undoQuickLogRun, UNDO_GRACE_MS } from './undo';

const C1 = 'c-undo-1';
const U1 = { id: 'u-undo-1', role: 'member' as const };
const U2 = { id: 'u-undo-2', role: 'member' as const };

// Rows get their createdAt from the database clock, so undo runs on the real
// clock. Doses below are given at a fixed day only to pick the occurrence.
const at = (h: number, m = 0, day = 9) => new Date(2026, 10, day, h, m, 0);
const GIVEN_NOW = at(8, 5);
const tooLate = () => new Date(Date.now() + UNDO_GRACE_MS + 60_000);

function medInput(p: Partial<MedicationInput> = {}): MedicationInput {
	return {
		name: 'Carprofen',
		dose: null,
		instructions: null,
		startedOn: '2026-11-01',
		endedOn: null,
		supplyId: null,
		doseUnits: 1,
		...p
	};
}

let n = 0;
async function addReminder(medicationId: string, dueAt: Date, isRecurring = true): Promise<string> {
	const id = `r-undo-${++n}`;
	await db.insert(schema.reminders).values({
		id,
		companionId: C1,
		title: 'Pill',
		type: 'medication',
		dueAt,
		medicationId,
		isRecurring,
		recurrenceUnit: isRecurring ? 'day' : null,
		recurrenceInterval: isRecurring ? 1 : null,
		recurrenceAnchor: isRecurring ? 'interval' : null
	});
	return id;
}
const reminder = async (id: string) =>
	db.query.reminders.findFirst({ where: eq(schema.reminders.id, id) });
const seriesRows = (medicationId: string) =>
	db.select().from(schema.reminders).where(eq(schema.reminders.medicationId, medicationId));
const dose = async (id: string) =>
	db.query.medicationDoses.findFirst({ where: eq(schema.medicationDoses.id, id) });

async function given(medicationId: string, user = U1) {
	const res = await logDose(medicationId, user, { now: GIVEN_NOW });
	if (typeof res === 'string') throw new Error(res);
	return res;
}

beforeAll(async () => {
	await db.insert(schema.users).values([
		{ id: U1.id, username: U1.id, displayName: 'One', role: 'member', passwordHash: 'x' },
		{ id: U2.id, username: U2.id, displayName: 'Two', role: 'member', passwordHash: 'x' }
	]);
	await db.insert(schema.companions).values({ id: C1, name: 'Rex', species: 'dog' });
});

describe('undoQuickLogRun', () => {
	it('deletes the events and dose, restores stock and reopens the one-off', async () => {
		const supplyId = await createSupply(
			{
				name: 'Tablets',
				kind: 'counted',
				unit: 'tablets',
				startingQuantity: 10,
				firstPurchaseDate: null,
				lastsDays: null,
				expiresOn: null,
				alertsEnabled: true,
				runOutLeadDays: '7',
				expiryLeadDays: '14',
				lowStockAt: null,
				notes: null
			},
			[C1],
			U1.id
		);
		const medId = await createMedication(
			C1,
			medInput({ startedOn: '2020-01-01', supplyId, doseUnits: 1 }),
			U1.id
		);
		const oneOff = await addReminder(medId, new Date(), false);
		const qlId = await createQuickLog(U1, {
			name: 'Morning',
			items: [
				{ kind: 'activity', type: 'walk', subtypes: [], durationMinutes: 20, note: null },
				{ kind: 'dose', medicationId: medId }
			],
			isEnabled: true,
			companionIds: [C1]
		});

		const res = await executeQuickLog({ user: U1, quickLogId: qlId, companionIds: [C1] });
		if (!res.ok) throw new Error(res.code);
		const { run } = res;
		expect(run.eventIds).toHaveLength(1);
		expect(run.doses).toEqual([expect.objectContaining({ completedReminderId: oneOff })]);
		const stock = async () =>
			(await db.query.supplies.findFirst({ where: eq(schema.supplies.id, supplyId) }))!.quantity;
		expect(await stock()).toBe(9);

		expect(undoQuickLogRun(U1, run)).toEqual({ undone: 2 });

		const events = await db.query.dailyEvents.findMany({
			where: eq(schema.dailyEvents.id, run.eventIds[0])
		});
		expect(events).toEqual([]);
		expect(await dose(run.doses[0].doseId)).toBeUndefined();
		expect(await stock()).toBe(10);
		expect(await reminder(oneOff)).toMatchObject({
			completedAt: null,
			completedBy: null,
			outcome: null
		});

		// A second undo of the same run has nothing left to do.
		expect(undoQuickLogRun(U1, run)).toEqual({ undone: 0 });
	});

	it("leaves another user's events and doses alone", async () => {
		const medId = await createMedication(C1, medInput(), U2.id);
		const r = await addReminder(medId, at(8));
		const d = await given(medId, U2);
		const eventId = `e-undo-${++n}`;
		await db.insert(schema.dailyEvents).values({
			id: eventId,
			companionId: C1,
			type: 'walk',
			loggedAt: new Date(),
			loggedBy: U2.id
		});

		const run = { eventIds: [eventId], doses: [{ ...d, medicationId: medId, companionId: C1 }] };
		expect(undoQuickLogRun(U1, { ...run, skipped: [] })).toEqual({ undone: 0 });
		expect(
			await db.query.dailyEvents.findFirst({ where: eq(schema.dailyEvents.id, eventId) })
		).toBeDefined();
		expect(await dose(d.doseId)).toBeDefined();
		expect((await reminder(r))?.outcome).toBe('completed');
	});

	it('leaves events and doses older than the grace period alone', async () => {
		const medId = await createMedication(C1, medInput(), U1.id);
		await addReminder(medId, at(8));
		const d = await given(medId);
		const eventId = `e-undo-${++n}`;
		await db.insert(schema.dailyEvents).values({
			id: eventId,
			companionId: C1,
			type: 'walk',
			loggedAt: new Date(),
			loggedBy: U1.id
		});

		const run = {
			eventIds: [eventId],
			doses: [{ ...d, medicationId: medId, companionId: C1 }],
			skipped: []
		};
		expect(undoQuickLogRun(U1, run, tooLate())).toEqual({ undone: 0 });
		expect(
			await db.query.dailyEvents.findFirst({ where: eq(schema.dailyEvents.id, eventId) })
		).toBeDefined();
		expect(await dose(d.doseId)).toBeDefined();
	});
});

describe('undoDoseEffects', () => {
	it('reopens a recurring occurrence and deletes the next one it spawned', async () => {
		const medId = await createMedication(C1, medInput(), U1.id);
		const r8 = await addReminder(medId, at(8));
		const d = await given(medId);
		expect(d.completedReminderId).toBe(r8);
		expect(await seriesRows(medId)).toHaveLength(2);

		expect(undoDoseEffects(U1, d)).toBe(true);

		expect(await dose(d.doseId)).toBeUndefined();
		const rows = await seriesRows(medId);
		expect(rows.map((r) => r.id)).toEqual([r8]);
		expect(rows[0]).toMatchObject({ completedAt: null, outcome: null });
		expect(undoDoseEffects(U1, d)).toBe(false);
	});

	it('keeps catch-up skipped occurrences skipped', async () => {
		const medId = await createMedication(C1, medInput(), U1.id);
		const missed = await addReminder(medId, at(8, 0, 6));
		const d = await given(medId);

		expect(undoDoseEffects(U1, d)).toBe(true);

		const byDay = new Map((await seriesRows(medId)).map((r) => [r.dueAt.getDate(), r]));
		expect(byDay.get(6)).toMatchObject({ id: missed, outcome: 'skipped' });
		expect(byDay.get(7)?.outcome).toBe('skipped');
		expect(byDay.get(8)?.outcome).toBe('skipped');
		expect(byDay.get(9)).toMatchObject({ id: d.completedReminderId, outcome: null });
		expect(byDay.has(10)).toBe(false);
	});

	it("does not undo another user's dose", async () => {
		const medId = await createMedication(C1, medInput(), U1.id);
		const r8 = await addReminder(medId, at(8));
		const d = await given(medId, U2);
		expect(undoDoseEffects(U1, d)).toBe(false);
		expect(await dose(d.doseId)).toBeDefined();
		expect((await reminder(r8))?.outcome).toBe('completed');
	});

	it('does not undo a dose older than the grace period', async () => {
		const medId = await createMedication(C1, medInput(), U1.id);
		await addReminder(medId, at(8));
		const d = await given(medId);
		expect(undoDoseEffects(U1, d, tooLate())).toBe(false);
		expect(await dose(d.doseId)).toBeDefined();
	});

	it('deletes the dose but leaves the reminder completed once the medication ended', async () => {
		const medId = await createMedication(C1, medInput(), U1.id);
		const r8 = await addReminder(medId, at(8));
		const d = await given(medId);
		const yesterday = new Date();
		yesterday.setDate(yesterday.getDate() - 1);
		await db
			.update(schema.medications)
			.set({ endedOn: localDateISO(yesterday) })
			.where(eq(schema.medications.id, medId));

		expect(undoDoseEffects(U1, d)).toBe(true);
		expect(await dose(d.doseId)).toBeUndefined();
		expect((await reminder(r8))?.outcome).toBe('completed');
	});

	it('deletes the dose but leaves the reminder completed when a later one is resolved', async () => {
		const medId = await createMedication(C1, medInput(), U1.id);
		const r8 = await addReminder(medId, at(8));
		const d = await given(medId);
		const next = (await seriesRows(medId)).find((r) => r.id !== r8)!;
		skipReminder(next, U1.id);

		expect(undoDoseEffects(U1, d)).toBe(true);
		expect(await dose(d.doseId)).toBeUndefined();
		expect((await reminder(r8))?.outcome).toBe('completed');
		expect((await reminder(next.id))?.outcome).toBe('skipped');
	});

	it('does not reopen a reminder the dose is not linked to', async () => {
		const medId = await createMedication(C1, medInput(), U1.id);
		const r8 = await addReminder(medId, at(8));
		const linked = await given(medId);
		// A second tap is a manual dose; pointing it at r8 must not reopen r8.
		const manual = await given(medId);
		expect(manual.completedReminderId).toBeNull();

		expect(undoDoseEffects(U1, { doseId: manual.doseId, completedReminderId: r8 })).toBe(true);
		expect(await dose(manual.doseId)).toBeUndefined();
		expect(await dose(linked.doseId)).toBeDefined();
		expect((await reminder(r8))?.outcome).toBe('completed');
	});
});
