import { describe, it, expect, beforeAll, vi } from 'vitest';
import * as dailyEvents from '#lib/server/daily-events.js';
import { eq, inArray } from 'drizzle-orm';
import type { DailyEventType } from '#lib/activityTypes.js';
import type { QuickLogItemInput } from '#lib/quickLogItems.js';
import { createCustomActivity, archiveCustomActivity } from '#lib/server/custom-activities.js';
import { localDateISO } from '#lib/date.js';
import { db, schema } from '#lib/server/db/index.js';
import {
	createQuickLog,
	updateQuickLog,
	deleteQuickLog,
	setQuickLogEnabled,
	moveQuickLog,
	shareQuickLog,
	listQuickLogs,
	listQuickLogButtons,
	listDoseMedicationOptions,
	executeQuickLog
} from './quick-logs';

vi.mock('#lib/server/daily-events.js', async (orig) => {
	const real = await orig<typeof import('#lib/server/daily-events.js')>();
	return { ...real, logDailyEvent: vi.fn(real.logDailyEvent) };
});

const HOUR = 60 * 60 * 1000;

const OWNER = { id: 'ql-owner', role: 'member' as const };
const OTHER = { id: 'ql-other', role: 'member' as const };
const CT = { id: 'ql-ct', role: 'caretaker' as const };

function act(
	type: DailyEventType,
	over: Partial<{
		subtypes: string[];
		durationMinutes: number | null;
		note: string | null;
		customActivityId: string | null;
	}> = {}
): QuickLogItemInput {
	return {
		kind: 'activity',
		type,
		subtypes: [],
		durationMinutes: null,
		note: null,
		customActivityId: null,
		...over
	};
}

describe('quick logs', () => {
	beforeAll(async () => {
		await db.insert(schema.users).values([
			{ id: OWNER.id, username: OWNER.id, displayName: 'Owner', role: 'member' },
			{ id: OTHER.id, username: OTHER.id, displayName: 'Other', role: 'member' },
			{ id: CT.id, username: CT.id, displayName: 'Care', role: 'caretaker' }
		] as (typeof schema.users.$inferInsert)[]);
		await db.insert(schema.companions).values([
			{ id: 'ql-c1', name: 'Rex' },
			{ id: 'ql-c2', name: 'Luna' },
			{ id: 'ql-c3', name: 'Gone', isActive: false }
		] as (typeof schema.companions.$inferInsert)[]);
		// Caretaker assigned to c1 only, currently on shift.
		await db.insert(schema.companionCaretakers).values({ companionId: 'ql-c1', userId: CT.id });
		await db.insert(schema.caretakerShifts).values({
			id: 'ql-shift',
			userId: CT.id,
			startAt: new Date(Date.now() - HOUR),
			endAt: new Date(Date.now() + HOUR)
		} as typeof schema.caretakerShifts.$inferInsert);
	});

	const baseInput = {
		name: 'Evening walk',
		items: [act('walk', { durationMinutes: 30, note: 'around the block' })],
		isEnabled: true,
		companionIds: ['ql-c1', 'ql-c2']
	};

	it('create assigns companions and appends sortOrder', async () => {
		const id1 = await createQuickLog(OWNER, baseInput);
		const id2 = await createQuickLog(OWNER, {
			...baseInput,
			name: 'Breakfast',
			items: [act('meal', { durationMinutes: 20 })]
		});

		const list = await listQuickLogs(OWNER.id);
		const q1 = list.find((q) => q.id === id1)!;
		const q2 = list.find((q) => q.id === id2)!;
		expect(q1.companions.map((c) => c.companionId).sort()).toEqual(['ql-c1', 'ql-c2']);
		expect(q2.sortOrder).toBeGreaterThan(q1.sortOrder);
		// meal has no duration → normalized away
		expect(q2.durationMinutes).toBeNull();
	});

	it('archived companions are dropped from assignment', async () => {
		const id = await createQuickLog(OWNER, { ...baseInput, companionIds: ['ql-c1', 'ql-c3'] });
		const q = (await listQuickLogs(OWNER.id)).find((x) => x.id === id)!;
		expect(q.companions.map((c) => c.companionId)).toEqual(['ql-c1']);
		await deleteQuickLog(OWNER.id, id);
	});

	it('update is ownership-scoped and replaces the assignment set', async () => {
		const id = await createQuickLog(OWNER, baseInput);

		expect(await updateQuickLog(OTHER, id, { ...baseInput, name: 'Stolen' })).toBe(false);

		expect(
			await updateQuickLog(OWNER, id, { ...baseInput, name: 'Renamed', companionIds: ['ql-c2'] })
		).toBe(true);
		const q = (await listQuickLogs(OWNER.id)).find((x) => x.id === id)!;
		expect(q.name).toBe('Renamed');
		expect(q.companions.map((c) => c.companionId)).toEqual(['ql-c2']);
		await deleteQuickLog(OWNER.id, id);
	});

	it('delete and toggle are ownership-scoped', async () => {
		const id = await createQuickLog(OWNER, baseInput);
		expect(await deleteQuickLog(OTHER.id, id)).toBe(false);
		expect(await setQuickLogEnabled(OTHER.id, id, false)).toBe(false);
		expect(await setQuickLogEnabled(OWNER.id, id, false)).toBe(true);
		expect(await deleteQuickLog(OWNER.id, id)).toBe(true);
	});

	it('move swaps neighbors and no-ops at the edges', async () => {
		const ids = (await listQuickLogs(OWNER.id)).map((q) => q.id);
		expect(ids.length).toBeGreaterThanOrEqual(2);

		await moveQuickLog(OWNER.id, ids[0], 'up'); // edge no-op
		expect((await listQuickLogs(OWNER.id)).map((q) => q.id)).toEqual(ids);

		await moveQuickLog(OWNER.id, ids[0], 'down');
		const after = (await listQuickLogs(OWNER.id)).map((q) => q.id);
		expect(after[0]).toBe(ids[1]);
		expect(after[1]).toBe(ids[0]);

		await moveQuickLog(OWNER.id, ids[0], 'up'); // restore
	});

	it('share copies independently, filtered to what the recipient may target', async () => {
		const id = await createQuickLog(OWNER, { ...baseInput, name: 'Shared walk' });

		// Member recipient gets both companions; caretaker only their assigned one.
		expect(await shareQuickLog(OWNER.id, id, [OTHER.id, CT.id, OWNER.id, 'nobody'])).toBe(2);

		const otherCopy = (await listQuickLogs(OTHER.id)).find((q) => q.name === 'Shared walk')!;
		expect(otherCopy.id).not.toBe(id);
		expect(otherCopy.companions.map((c) => c.companionId).sort()).toEqual(['ql-c1', 'ql-c2']);
		// Shared copies land disabled; the recipient must opt in before use.
		expect(otherCopy.isEnabled).toBe(false);

		const ctCopy = (await listQuickLogs(CT.id)).find((q) => q.name === 'Shared walk')!;
		expect(ctCopy.companions.map((c) => c.companionId)).toEqual(['ql-c1']);
		expect(ctCopy.isEnabled).toBe(false);

		// Copies are independent: editing the original doesn't touch them.
		await updateQuickLog(OWNER, id, { ...baseInput, name: 'Shared walk v2' });
		expect((await listQuickLogs(OTHER.id)).find((q) => q.id === otherCopy.id)!.name).toBe(
			'Shared walk'
		);
		await deleteQuickLog(OWNER.id, id);
	});

	it('recipients who can target none of the companions are skipped, not counted', async () => {
		// Only ql-c2, which the caretaker (assigned to ql-c1) cannot target.
		const id = await createQuickLog(OWNER, {
			...baseInput,
			name: 'C2 only',
			companionIds: ['ql-c2']
		});

		// Member OTHER can target ql-c2 (1 copy); caretaker CT gets zero targets → skipped.
		expect(await shareQuickLog(OWNER.id, id, [OTHER.id, CT.id])).toBe(1);
		expect((await listQuickLogs(CT.id)).find((q) => q.name === 'C2 only')).toBeUndefined();

		await deleteQuickLog(OWNER.id, id);
	});

	it('sharing a quick log you do not own copies nothing', async () => {
		const foreign = await createQuickLog(OTHER, { ...baseInput, name: 'Not yours' });
		expect(await shareQuickLog(OWNER.id, foreign, [OWNER.id])).toBe(0);
		await deleteQuickLog(OTHER.id, foreign);
	});

	it('execute logs the configured event for the remembered/assigned set', async () => {
		const id = await createQuickLog(OWNER, baseInput);

		const res = await executeQuickLog({ user: OWNER, quickLogId: id });
		expect(res.ok).toBe(true);
		if (!res.ok) return;
		expect(res.ids).toHaveLength(2); // both assigned companions

		const row = await db.query.dailyEvents.findFirst({
			where: eq(schema.dailyEvents.id, res.ids[0])
		});
		expect(row?.type).toBe('walk');
		expect(row?.notes).toBe('around the block');
		expect(row?.durationMinutes).toBe(30);
		await deleteQuickLog(OWNER.id, id);
	});

	it('execute remembers the selection only when asked, and reuses it', async () => {
		const id = await createQuickLog(OWNER, baseInput);

		// Remember a narrowed selection…
		const r1 = await executeQuickLog({
			user: OWNER,
			quickLogId: id,
			companionIds: ['ql-c2'],
			rememberSelection: true
		});
		expect(r1.ok).toBe(true);

		// …an execute without explicit targets uses it.
		const r2 = await executeQuickLog({ user: OWNER, quickLogId: id });
		expect(r2.ok && r2.ids.length === 1).toBe(true);

		// rememberSelection=false does not overwrite the memory.
		const r3 = await executeQuickLog({
			user: OWNER,
			quickLogId: id,
			companionIds: ['ql-c1', 'ql-c2'],
			rememberSelection: false
		});
		expect(r3.ok).toBe(true);
		const q = (await listQuickLogs(OWNER.id)).find((x) => x.id === id)!;
		expect(q.rememberAlso).toBe(false);
		expect(JSON.parse(q.lastCompanionIds ?? '[]')).toEqual(['ql-c2']);
		await deleteQuickLog(OWNER.id, id);
	});

	it('execute rejects disabled, foreign, and unknown quick logs', async () => {
		const id = await createQuickLog(OWNER, { ...baseInput, isEnabled: false });
		expect(await executeQuickLog({ user: OWNER, quickLogId: id })).toEqual({
			ok: false,
			code: 'disabled'
		});
		expect(await executeQuickLog({ user: OTHER, quickLogId: id })).toEqual({
			ok: false,
			code: 'notFound'
		});
		expect(await executeQuickLog({ user: OWNER, quickLogId: 'nope' })).toEqual({
			ok: false,
			code: 'notFound'
		});
		await deleteQuickLog(OWNER.id, id);
	});

	it('caretaker execution enforces shift and assignment rules', async () => {
		const id = await createQuickLog(CT, { ...baseInput, companionIds: ['ql-c1'] });
		const ok = await executeQuickLog({ user: CT, quickLogId: id });
		expect(ok.ok).toBe(true);

		// Targets outside the assignment set are filtered → noTargets.
		expect(await executeQuickLog({ user: CT, quickLogId: id, companionIds: ['ql-c2'] })).toEqual({
			ok: false,
			code: 'noTargets'
		});
		await deleteQuickLog(CT.id, id);
	});

	it('buttons list is enabled-only, scoped by companion, and prefilled', async () => {
		const id1 = await createQuickLog(OWNER, baseInput);
		const id2 = await createQuickLog(OWNER, {
			...baseInput,
			name: 'Solo',
			companionIds: ['ql-c2']
		});
		const id3 = await createQuickLog(OWNER, { ...baseInput, name: 'Off', isEnabled: false });

		const all = await listQuickLogButtons(OWNER);
		expect(all.map((b) => b.id)).toContain(id1);
		expect(all.map((b) => b.id)).toContain(id2);
		expect(all.map((b) => b.id)).not.toContain(id3);

		const forC1 = await listQuickLogButtons(OWNER, 'ql-c1');
		expect(forC1.map((b) => b.id)).toContain(id1);
		expect(forC1.map((b) => b.id)).not.toContain(id2);
		expect(forC1.find((b) => b.id === id1)!.prefillCompanionIds).toContain('ql-c1');

		for (const id of [id1, id2, id3]) await deleteQuickLog(OWNER.id, id);
	});

	it('create persists subtypes and execute copies them onto the event', async () => {
		const id = await createQuickLog(OWNER, {
			...baseInput,
			name: 'Pee break',
			items: [act('bathroom', { subtypes: ['pee'] })],
			companionIds: ['ql-c1']
		});
		const list = await listQuickLogs(OWNER.id);
		expect(list.find((q) => q.id === id)?.subtypes).toEqual(['pee']);
		expect(list.find((q) => q.id === id)?.items[0].kind).toBe('activity');

		const res = await executeQuickLog({ user: OWNER, quickLogId: id, companionIds: ['ql-c1'] });
		expect(res.ok).toBe(true);
		if (!res.ok) return;
		const event = await db.query.dailyEvents.findFirst({
			where: eq(schema.dailyEvents.id, res.ids[0])
		});
		expect(event?.subtypes).toEqual(['pee']);
	});

	it('create drops subtypes that do not belong to the type', async () => {
		const id = await createQuickLog(OWNER, {
			...baseInput,
			name: 'Bad subtype',
			items: [act('walk', { subtypes: ['pee'] })] // walk has no 'pee'
		});
		const list = await listQuickLogs(OWNER.id);
		expect(list.find((q) => q.id === id)?.subtypes).toBeNull();
	});
});

describe('quick logs and species', () => {
	const user = OWNER;
	const dogId = 'ql-c1';
	const catId = 'ql-cat';

	beforeAll(async () => {
		await db.insert(schema.companions).values({
			id: catId,
			name: 'Whiskers',
			species: 'cat'
		} as typeof schema.companions.$inferInsert);
	});

	// Saving drops disallowed targets, so a stale assignment (the companion's
	// species changed after setup) is written directly.
	async function assignStale(quickLogId: string, companionId: string) {
		await db.insert(schema.quickLogCompanions).values({ quickLogId, companionId });
	}

	it('create and update drop targets whose species cannot have the type', async () => {
		const input = {
			name: 'Potty save',
			items: [act('bathroom')],
			isEnabled: true,
			companionIds: [dogId, catId]
		};
		const id = await createQuickLog(user, input);
		const assignedIds = async () =>
			(await listQuickLogs(user.id)).find((q) => q.id === id)!.companions.map((c) => c.companionId);
		expect(await assignedIds()).toEqual([dogId]);

		await updateQuickLog(user, id, { ...input, items: [act('litter')] });
		expect(await assignedIds()).toEqual([catId]);
		await deleteQuickLog(user.id, id);
	});

	it('executeQuickLog skips a cat for a bathroom quick log', async () => {
		const id = await createQuickLog(user, {
			name: 'Potty',
			items: [act('bathroom')],
			isEnabled: true,
			companionIds: [dogId]
		});
		await assignStale(id, catId);
		const res = await executeQuickLog({ user, quickLogId: id, companionIds: [dogId, catId] });
		expect(res.ok).toBe(true);
		const rows = await db.query.dailyEvents.findMany({
			where: inArray(schema.dailyEvents.id, (res as { ids: string[] }).ids)
		});
		expect(rows.map((r) => r.companionId)).toEqual([dogId]);
		await deleteQuickLog(user.id, id);
	});

	it('executeQuickLog returns typeNotAllowedForSpecies when every target is disallowed', async () => {
		const id = await createQuickLog(user, {
			name: 'Potty cat',
			items: [act('bathroom')],
			isEnabled: true,
			companionIds: []
		});
		await assignStale(id, catId);
		const res = await executeQuickLog({ user, quickLogId: id });
		expect(res).toEqual({ ok: false, code: 'typeNotAllowedForSpecies' });
		await deleteQuickLog(user.id, id);
	});

	it('executeQuickLog falls back to allowed targets when the remembered one changed species', async () => {
		const pupId = 'ql-pup';
		await db.insert(schema.companions).values({
			id: pupId,
			name: 'Pup',
			species: 'dog'
		} as typeof schema.companions.$inferInsert);
		const id = await createQuickLog(user, {
			name: 'Potty remembered',
			items: [act('bathroom')],
			isEnabled: true,
			companionIds: [dogId, pupId]
		});
		const r1 = await executeQuickLog({
			user,
			quickLogId: id,
			companionIds: [pupId],
			rememberSelection: true
		});
		expect(r1.ok).toBe(true);

		// The remembered companion is now a cat: the prefill path uses the dog.
		await db
			.update(schema.companions)
			.set({ species: 'cat' })
			.where(eq(schema.companions.id, pupId));
		const res = await executeQuickLog({ user, quickLogId: id });
		expect(res.ok).toBe(true);
		const rows = await db.query.dailyEvents.findMany({
			where: inArray(schema.dailyEvents.id, (res as { ids: string[] }).ids)
		});
		expect(rows.map((r) => r.companionId)).toEqual([dogId]);
		await deleteQuickLog(user.id, id);
	});

	it('listQuickLogButtons filters targets and hides buttons by species', async () => {
		const id = await createQuickLog(user, {
			name: 'Potty both',
			items: [act('bathroom')],
			isEnabled: true,
			companionIds: [dogId]
		});
		await assignStale(id, catId);
		const all = await listQuickLogButtons(user);
		const b = all.find((x) => x.id === id)!;
		expect(b.companionIds).toEqual([dogId]);
		expect(b.prefillCompanionIds).not.toContain(catId);

		const onCat = await listQuickLogButtons(user, catId);
		expect(onCat.find((x) => x.id === id)).toBeUndefined();
		const onDog = await listQuickLogButtons(user, dogId);
		expect(onDog.find((x) => x.id === id)).toBeDefined();

		await deleteQuickLog(user.id, id);
	});
});

describe('quick log items', () => {
	const owner = { id: 'qi-owner', role: 'member' as const };
	const member2 = { id: 'qi-member', role: 'member' as const };
	const ct = { id: 'qi-ct', role: 'caretaker' as const };
	const dog = 'qi-dog';
	const dog2 = 'qi-dog2';
	const cat = 'qi-cat';
	const medActive = 'qi-med-active';
	const medEnded = 'qi-med-ended';
	const medOther = 'qi-med-other';

	beforeAll(async () => {
		await db.insert(schema.users).values([
			{ id: owner.id, username: owner.id, displayName: 'O', role: 'member' },
			{ id: member2.id, username: member2.id, displayName: 'M', role: 'member' },
			{ id: ct.id, username: ct.id, displayName: 'C', role: 'caretaker' }
		] as (typeof schema.users.$inferInsert)[]);
		await db.insert(schema.companions).values([
			{ id: dog, name: 'Dog', species: 'dog' },
			{ id: dog2, name: 'Dog2', species: 'dog' },
			{ id: cat, name: 'Cat', species: 'cat' }
		] as (typeof schema.companions.$inferInsert)[]);
		await db.insert(schema.companionCaretakers).values({ companionId: dog, userId: ct.id });
		await db.insert(schema.caretakerShifts).values({
			id: 'qi-shift',
			userId: ct.id,
			startAt: new Date(Date.now() - HOUR),
			endAt: new Date(Date.now() + HOUR)
		} as typeof schema.caretakerShifts.$inferInsert);
		await db.insert(schema.medications).values([
			{ id: medActive, companionId: dog, name: 'Apoquel', startedOn: '2020-01-01' },
			{
				id: medEnded,
				companionId: dog,
				name: 'Old',
				startedOn: '2020-01-01',
				endedOn: '2021-01-01'
			},
			{ id: medOther, companionId: dog2, name: 'Other', startedOn: '2020-01-01' }
		] as (typeof schema.medications.$inferInsert)[]);
	});

	const dose = (medicationId: string): QuickLogItemInput => ({ kind: 'dose', medicationId });
	const input = (items: QuickLogItemInput[], companionIds = [dog]) => ({
		name: 'Routine',
		items,
		isEnabled: true,
		companionIds
	});
	const itemsOf = async (userId: string, id: string) =>
		(await listQuickLogs(userId)).find((q) => q.id === id)!.items;

	it('stores meal, walk and dose in order and mirrors the first activity', async () => {
		const id = await createQuickLog(
			owner,
			input([
				act('meal', { note: 'kibble' }),
				act('walk', { durationMinutes: 15 }),
				dose(medActive)
			])
		);
		const items = await itemsOf(owner.id, id);
		expect(items.map((i) => [i.position, i.kind])).toEqual([
			[0, 'activity'],
			[1, 'activity'],
			[2, 'dose']
		]);
		expect(items[0]).toMatchObject({ type: 'meal', note: 'kibble', durationMinutes: null });
		expect(items[1]).toMatchObject({ type: 'walk', durationMinutes: 15 });
		expect(items[2]).toMatchObject({ medicationId: medActive, medicationName: 'Apoquel' });
		const row = (await listQuickLogs(owner.id)).find((q) => q.id === id)!;
		expect(row.type).toBe('meal');
		expect(row.note).toBe('kibble');
		await deleteQuickLog(owner.id, id);
	});

	it('rejects a quick log with no activity item', async () => {
		await expect(createQuickLog(owner, input([dose(medActive)]))).rejects.toThrow(/activity/);
		const id = await createQuickLog(owner, input([act('meal')]));
		await expect(updateQuickLog(owner, id, input([dose(medActive)]))).rejects.toThrow(/activity/);
		await deleteQuickLog(owner.id, id);
	});

	it('caretakers never keep dose items', async () => {
		const id = await createQuickLog(ct, input([act('meal'), dose(medActive)]));
		expect((await itemsOf(ct.id, id)).map((i) => i.kind)).toEqual(['activity']);
		await deleteQuickLog(ct.id, id);
	});

	it('keeps a dose for an ended medication (run time skips it)', async () => {
		const id = await createQuickLog(owner, input([act('meal'), dose(medEnded), dose(medActive)]));
		const items = await itemsOf(owner.id, id);
		expect(items.map((i) => i.kind)).toEqual(['activity', 'dose', 'dose']);
		expect(items[1]).toMatchObject({ medicationId: medEnded, position: 1 });
		await updateQuickLog(owner, id, input([act('meal'), dose(medEnded)]));
		expect((await itemsOf(owner.id, id)).map((i) => i.kind)).toEqual(['activity', 'dose']);
		await deleteQuickLog(owner.id, id);
	});

	it("refuses a dose whose companion isn't selected instead of dropping it", async () => {
		await expect(createQuickLog(owner, input([act('meal'), dose(medOther)]))).rejects.toThrow(
			expect.objectContaining({ code: 'doseCompanion' })
		);
		const id = await createQuickLog(owner, input([act('meal'), dose(medActive)]));
		await expect(
			updateQuickLog(owner, id, input([act('meal'), dose(medActive)], [dog2]))
		).rejects.toThrow(expect.objectContaining({ code: 'doseCompanion' }));
		// A companion pruned for species counts as not selected.
		await expect(
			updateQuickLog(owner, id, input([act('litter'), dose(medActive)], [dog, cat]))
		).rejects.toThrow(expect.objectContaining({ code: 'doseCompanion' }));
		expect((await itemsOf(owner.id, id)).map((i) => i.kind)).toEqual(['activity', 'dose']);
		await deleteQuickLog(owner.id, id);
	});

	it('update replaces all items', async () => {
		const id = await createQuickLog(owner, input([act('meal'), dose(medActive)]));
		await updateQuickLog(owner, id, input([act('walk', { durationMinutes: 10 })]));
		const items = await itemsOf(owner.id, id);
		expect(items).toHaveLength(1);
		expect(items[0]).toMatchObject({ type: 'walk', position: 0, durationMinutes: 10 });
		const row = (await listQuickLogs(owner.id)).find((q) => q.id === id)!;
		expect(row.type).toBe('walk');
		await deleteQuickLog(owner.id, id);
	});

	it('buttons carry items with medication names and the first activity type', async () => {
		const id = await createQuickLog(owner, input([dose(medActive), act('walk')]));
		// dose first is allowed as long as an activity exists somewhere
		const b = (await listQuickLogButtons(owner)).find((x) => x.id === id)!;
		expect(b.type).toBe('walk');
		expect(b.items.map((i) => i.kind)).toEqual(['dose', 'activity']);
		expect(b.items[0]).toMatchObject({ medicationName: 'Apoquel', companionId: dog });
		await deleteQuickLog(owner.id, id);
	});

	it('keeps a cat assigned when any activity item allows its species', async () => {
		const id = await createQuickLog(owner, input([act('walk'), act('litter')], [dog, cat]));
		const q = (await listQuickLogs(owner.id)).find((x) => x.id === id)!;
		expect(q.companions.map((c) => c.companionId).sort()).toEqual([cat, dog].sort());
		await deleteQuickLog(owner.id, id);
	});

	it('share drops doses for caretaker recipients and keeps them for members', async () => {
		const id = await createQuickLog(owner, input([act('meal'), dose(medActive)]));
		expect(await shareQuickLog(owner.id, id, [ct.id, member2.id])).toBe(2);
		const ctCopy = (await listQuickLogs(ct.id)).find((q) => q.name === 'Routine')!;
		expect(ctCopy.items.map((i) => i.kind)).toEqual(['activity']);
		const mCopy = (await listQuickLogs(member2.id)).find((q) => q.name === 'Routine')!;
		expect(mCopy.items.map((i) => i.kind)).toEqual(['activity', 'dose']);
		expect(mCopy.items[1]).toMatchObject({ medicationId: medActive, position: 1 });
		expect(mCopy.items[1].id).not.toBe((await itemsOf(owner.id, id))[1].id);
		await deleteQuickLog(owner.id, id);
	});

	describe('running items', () => {
		const runQuickLog = async (userId: string, id: string, extra = {}) => {
			const res = await executeQuickLog({
				user: userId === ct.id ? ct : owner,
				quickLogId: id,
				...extra
			});
			if (!res.ok) throw new Error(res.code);
			return res.run;
		};
		const medRun = 'qi-med-run';
		const dueId = 'qi-due-reminder';

		beforeAll(async () => {
			await db.insert(schema.medications).values({
				id: medRun,
				companionId: dog,
				name: 'Runner',
				startedOn: '2020-01-01'
			} as typeof schema.medications.$inferInsert);
			await db.insert(schema.reminders).values({
				id: dueId,
				companionId: dog,
				title: 'Pill',
				type: 'medication',
				dueAt: new Date(Date.now() + 60_000),
				medicationId: medRun,
				isRecurring: true,
				recurrenceUnit: 'day',
				recurrenceInterval: 1,
				recurrenceAnchor: 'interval'
			} as typeof schema.reminders.$inferInsert);
		});

		it('logs meal, walk and the due dose, then skips the dose when run again', async () => {
			const id = await createQuickLog(owner, input([act('meal'), act('walk'), dose(medRun)]));
			const first = await runQuickLog(owner.id, id);
			expect(first.eventIds).toHaveLength(2);
			expect(first.doses).toHaveLength(1);
			expect(first.doses[0]).toMatchObject({
				medicationId: medRun,
				companionId: dog,
				completedReminderId: dueId
			});
			const again = await runQuickLog(owner.id, id);
			expect(again.eventIds).toHaveLength(2);
			expect(again.doses).toEqual([]);
			const doseItem = (await itemsOf(owner.id, id))[2];
			expect(again.skipped).toEqual([{ itemId: doseItem.id, reason: 'alreadyGiven' }]);
			await deleteQuickLog(owner.id, id);
		});

		it('skips a dose whose medication ended after saving, still logging activities', async () => {
			const id = await createQuickLog(owner, input([act('meal'), dose(medActive)]));
			await db
				.update(schema.medications)
				.set({ endedOn: '2021-01-01' })
				.where(eq(schema.medications.id, medActive));
			const run = await runQuickLog(owner.id, id);
			await db
				.update(schema.medications)
				.set({ endedOn: null })
				.where(eq(schema.medications.id, medActive));
			expect(run.eventIds).toHaveLength(1);
			expect(run.skipped.map((s) => s.reason)).toEqual(['ended']);
			await deleteQuickLog(owner.id, id);
		});

		it('gives a dose on a backdated run of a medication that started today', async () => {
			const medToday = 'qi-med-today';
			await db.insert(schema.medications).values({
				id: medToday,
				companionId: dog,
				name: 'New',
				startedOn: localDateISO()
			} as typeof schema.medications.$inferInsert);
			const id = await createQuickLog(owner, input([act('meal'), dose(medToday)]));
			const run = await runQuickLog(owner.id, id, {
				loggedAt: new Date(Date.now() - 2 * 24 * HOUR)
			});
			expect(run.skipped).toEqual([]);
			expect(run.doses.map((d) => d.medicationId)).toEqual([medToday]);
			await deleteQuickLog(owner.id, id);
		});

		it("skips a dose of a medication that hasn't started", async () => {
			const medLater = 'qi-med-later';
			await db.insert(schema.medications).values({
				id: medLater,
				companionId: dog,
				name: 'Later',
				startedOn: '2999-01-01'
			} as typeof schema.medications.$inferInsert);
			const id = await createQuickLog(owner, input([act('meal'), dose(medLater)]));
			const run = await runQuickLog(owner.id, id);
			expect(run.doses).toEqual([]);
			expect(run.skipped.map((s) => s.reason)).toEqual(['beforeStart']);
			await deleteQuickLog(owner.id, id);
		});

		it('skips doses for caretakers', async () => {
			const id = await createQuickLog(ct, input([act('meal')]));
			const [first] = await itemsOf(ct.id, id);
			const itemId = 'qi-ct-dose';
			await db.insert(schema.quickLogItems).values({
				id: itemId,
				quickLogId: id,
				position: 1,
				kind: 'dose',
				medicationId: medActive
			} as typeof schema.quickLogItems.$inferInsert);
			expect(first.kind).toBe('activity');
			const run = await runQuickLog(ct.id, id);
			expect(run.doses).toEqual([]);
			expect(run.skipped).toEqual([{ itemId, reason: 'caretaker' }]);
			await deleteQuickLog(ct.id, id);
		});

		it('skips a dose for a companion that is not among the chosen targets', async () => {
			const id = await createQuickLog(owner, input([act('meal'), dose(medOther)], [dog, dog2]));
			const run = await runQuickLog(owner.id, id, { companionIds: [dog] });
			expect(run.skipped.map((s) => s.reason)).toEqual(['notTargeted']);
			await deleteQuickLog(owner.id, id);
		});

		it('skips doses for an archived companion in the submitted ids', async () => {
			const gone = 'qi-gone';
			const goneMed = 'qi-gone-med';
			await db.insert(schema.companions).values({
				id: gone,
				name: 'Gone',
				species: 'dog',
				isActive: false
			} as typeof schema.companions.$inferInsert);
			await db.insert(schema.medications).values({
				id: goneMed,
				companionId: gone,
				name: 'Gone med',
				startedOn: '2020-01-01'
			} as typeof schema.medications.$inferInsert);
			const id = await createQuickLog(owner, input([act('meal')]));
			await db.insert(schema.quickLogCompanions).values({ quickLogId: id, companionId: gone });
			await db.insert(schema.quickLogItems).values({
				id: 'qi-gone-item',
				quickLogId: id,
				position: 1,
				kind: 'dose',
				medicationId: goneMed
			} as typeof schema.quickLogItems.$inferInsert);
			const run = await runQuickLog(owner.id, id, { companionIds: [dog, gone] });
			expect(run.eventIds).toHaveLength(1);
			expect(run.doses).toEqual([]);
			expect(run.skipped.map((x) => x.reason)).toEqual(['notTargeted']);
			await deleteQuickLog(owner.id, id);
		});

		it('reports an activity item that fails authorization as skipped', async () => {
			const id = await createQuickLog(owner, input([act('meal'), act('walk')]));
			const [, walk] = await itemsOf(owner.id, id);
			const real = await vi.importActual<typeof dailyEvents>('#lib/server/daily-events.js');
			// First item runs for real; the second is refused.
			vi.mocked(dailyEvents.logDailyEvent)
				.mockImplementationOnce(real.logDailyEvent)
				.mockResolvedValueOnce({ ok: false, code: 'notAssigned' });
			const run = await runQuickLog(owner.id, id);
			expect(run.eventIds).toHaveLength(1);
			expect(run.skipped).toEqual([{ itemId: walk.id, reason: 'notAllowed' }]);
			await deleteQuickLog(owner.id, id);
		});

		it('runs each activity for the targets whose species allows it', async () => {
			const id = await createQuickLog(owner, input([act('walk'), act('litter')], [dog, cat]));
			const run = await runQuickLog(owner.id, id);
			const rows = await db.query.dailyEvents.findMany({
				where: inArray(schema.dailyEvents.id, run.eventIds)
			});
			expect(rows.map((r) => `${r.type}:${r.companionId}`).sort()).toEqual(
				[`walk:${dog}`, `walk:${cat}`, `litter:${cat}`].sort()
			);
			await deleteQuickLog(owner.id, id);
		});

		it('offers active medications to members and none to caretakers', async () => {
			const options = await listDoseMedicationOptions(owner);
			expect(options.map((m) => m.id)).toEqual(expect.arrayContaining([medActive, medOther]));
			expect(options.map((m) => m.id)).not.toContain(medEnded);
			expect(options.find((m) => m.id === medActive)).toEqual({
				id: medActive,
				name: 'Apoquel',
				companionId: dog
			});
			expect(await listDoseMedicationOptions(ct)).toEqual([]);
		});
	});
});

describe('quick logs with custom activities', () => {
	const user = { id: 'qc-user', role: 'member' as const };
	const dog = 'qc-dog';
	let timed = '';
	let plain = '';

	const custom = (id: string, minutes: number | null = null) =>
		act('other', { customActivityId: id, durationMinutes: minutes });
	const input = (items: QuickLogItemInput[]) => ({
		name: 'Custom',
		items,
		isEnabled: true,
		companionIds: [dog]
	});

	beforeAll(async () => {
		await db.insert(schema.users).values({
			id: user.id,
			username: user.id,
			displayName: 'Custom',
			role: 'member'
		} as typeof schema.users.$inferInsert);
		await db.insert(schema.companions).values({
			id: dog,
			name: 'Dog',
			species: 'dog'
		} as typeof schema.companions.$inferInsert);
		const a = await createCustomActivity(user.id, {
			name: 'Scent work',
			icon: '🐽',
			instructions: null,
			hasDuration: true
		});
		const b = await createCustomActivity(user.id, {
			name: 'Cuddle',
			icon: null,
			instructions: null,
			hasDuration: false
		});
		if (!a.ok || !b.ok) throw new Error('seed failed');
		timed = a.id;
		plain = b.id;
	});

	it('stores the id and duration, and lists the activity ref', async () => {
		const id = await createQuickLog(user, input([custom(timed, 20)]));
		const q = (await listQuickLogs(user.id)).find((x) => x.id === id)!;
		const item = q.items[0];
		expect(item).toMatchObject({
			kind: 'activity',
			type: 'other',
			customActivityId: timed,
			durationMinutes: 20,
			customActivity: { name: 'Scent work', icon: '🐽', hasDuration: true }
		});
		const button = (await listQuickLogButtons(user)).find((b) => b.id === id)!;
		expect(button.customActivity).toEqual({ name: 'Scent work', icon: '🐽', hasDuration: true });
		await deleteQuickLog(user.id, id);
	});

	it('drops the duration when the custom activity has none', async () => {
		const id = await createQuickLog(user, input([custom(plain, 15)]));
		const q = (await listQuickLogs(user.id)).find((x) => x.id === id)!;
		expect(q.items[0]).toMatchObject({ durationMinutes: null });
		await deleteQuickLog(user.id, id);
	});

	it('refuses an unknown custom activity', async () => {
		await expect(createQuickLog(user, input([custom('nope')]))).rejects.toMatchObject({
			code: 'invalidActivity'
		});
	});

	it('executes with the id and duration, even after archiving', async () => {
		const id = await createQuickLog(user, input([custom(timed, 20)]));
		const first = await executeQuickLog({ user, quickLogId: id });
		if (!first.ok) throw new Error(first.code);
		await archiveCustomActivity(timed);
		const again = await executeQuickLog({ user, quickLogId: id });
		if (!again.ok) throw new Error(again.code);
		const rows = await db.query.dailyEvents.findMany({
			where: inArray(schema.dailyEvents.id, [...first.ids, ...again.ids])
		});
		expect(rows).toHaveLength(2);
		for (const r of rows) {
			expect(r).toMatchObject({ customActivityId: timed, durationMinutes: 20, type: 'other' });
		}
		await deleteQuickLog(user.id, id);
	});

	it('keeps the id when shared', async () => {
		await db.insert(schema.users).values({
			id: 'qc-peer',
			username: 'qc-peer',
			displayName: 'Peer',
			role: 'member'
		} as typeof schema.users.$inferInsert);
		const id = await createQuickLog(user, input([custom(plain)]));
		expect(await shareQuickLog(user.id, id, ['qc-peer'])).toBe(1);
		const copy = (await listQuickLogs('qc-peer'))[0];
		expect(copy.items[0]).toMatchObject({ customActivityId: plain });
	});
});
