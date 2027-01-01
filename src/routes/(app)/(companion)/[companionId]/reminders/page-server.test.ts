import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, schema } from '#lib/server/db/index.js';
import { completeReminder } from '#lib/server/reminders.js';
import { MAX_NOTE_LEN } from '#lib/textLimits.js';
import { actions, load } from './+page.server';

const companionId = 'rl-comp';
const day = (n: number) => new Date(2030, 5, n, 9, 0, 0);

function form(fields: Record<string, string>) {
	const fd = new FormData();
	for (const [k, v] of Object.entries(fields)) fd.set(k, v);
	return fd;
}

type Action = (e: never) => Promise<unknown>;
async function call(
	name: 'add' | 'update' | 'restore' | 'complete',
	fields: Record<string, string>
) {
	const event = {
		request: { formData: async () => form(fields) },
		params: { companionId },
		locals: { user: { id: 'rl-user', role: 'member' }, locale: 'en' }
	};
	return (actions[name] as unknown as Action)(event as never) as Promise<{
		status?: number;
		data?: { error?: string };
	}>;
}

const base = (over: Record<string, string> = {}) => ({
	title: 'Flea',
	type: 'medication',
	dueAt: day(20).toISOString(),
	...over
});

async function row(id: string) {
	return (await db.query.reminders.findFirst({ where: eq(schema.reminders.id, id) }))!;
}
async function lastTitled(title: string) {
	const rows = await db.query.reminders.findMany({
		where: eq(schema.reminders.title, title)
	});
	return rows[rows.length - 1];
}

describe('reminders add/update lead times', () => {
	beforeAll(async () => {
		await db.insert(schema.users).values({
			id: 'rl-user',
			username: 'rl-user',
			displayName: 'RL',
			role: 'member'
		} as typeof schema.users.$inferInsert);
		await db
			.insert(schema.companions)
			.values({ id: companionId, name: 'RL' } as typeof schema.companions.$inferInsert);
	});

	it('add and update refuse notes over the limit', async () => {
		const description = 'x'.repeat(MAX_NOTE_LEN + 1);
		const error = `Note is too long (max ${MAX_NOTE_LEN} characters).`;
		expect(await call('add', base({ title: 'add-wordy', description }))).toMatchObject({
			status: 400,
			data: { error }
		});
		expect(await lastTitled('add-wordy')).toBeUndefined();

		const max = description.slice(1);
		await call('add', base({ title: 'add-max', description: max }));
		const { id } = (await lastTitled('add-max'))!;
		expect(await call('update', base({ id, title: 'add-max', description }))).toMatchObject({
			status: 400,
			data: { error }
		});
		expect((await row(id)).description).toBe(max);
	});

	it('add stores canonical leads and arms them now', async () => {
		const before = Date.now();
		await call('add', base({ title: 'add-ok', notifyLeadDays: '2,7' }));
		const r = (await lastTitled('add-ok'))!;
		expect(r.notifyLeadDays).toBe('7,2');
		expect(Math.abs(r.leadArmedAt!.getTime() - before)).toBeLessThan(5000);
	});

	it('add without leads stores null and does not arm', async () => {
		await call('add', base({ title: 'add-none' }));
		const r = (await lastTitled('add-none'))!;
		expect(r.notifyLeadDays).toBeNull();
		expect(r.leadArmedAt).toBeNull();
	});

	it('add rejects a lead as long as the repeat period', async () => {
		const res = await call(
			'add',
			base({
				title: 'add-long',
				notifyLeadDays: '7',
				isRecurring: 'on',
				recurrenceUnit: 'week',
				recurrenceInterval: '1'
			})
		);
		expect(res.status).toBe(400);
		expect(res.data?.error).toBe('Heads-up times must be shorter than the repeat period.');
		expect(await lastTitled('add-wordy')).toBeUndefined();
	});

	it('add rejects invalid and too many leads', async () => {
		const a = await call('add', base({ title: 'x1', notifyLeadDays: '2,2' }));
		expect(a.data?.error).toBe('Invalid heads-up times.');
		const b = await call('add', base({ title: 'x2', notifyLeadDays: '1,2,3,7' }));
		expect(b.data?.error).toBe('Use at most 3 heads-up times.');
	});

	async function seed(id: string, over: Partial<typeof schema.reminders.$inferInsert> = {}) {
		await db.insert(schema.reminders).values({
			id,
			companionId,
			title: id,
			type: 'other',
			dueAt: day(20),
			notifyLeadDays: '7',
			leadArmedAt: new Date(2030, 0, 1),
			loggedBy: 'rl-user',
			...over
		} as typeof schema.reminders.$inferInsert);
	}
	const upd = (id: string, over: Record<string, string> = {}) =>
		call('update', base({ id, title: id, ...over }));

	it('update without the field leaves leads and arming alone', async () => {
		await seed('u-absent');
		await upd('u-absent', { dueAt: day(20).toISOString() });
		const r = await row('u-absent');
		expect(r.notifyLeadDays).toBe('7');
		expect(r.leadArmedAt).toEqual(new Date(2030, 0, 1));
	});

	it('update without the field keeps leads but re-arms when dueAt moves', async () => {
		await seed('u-absent-due');
		const before = Date.now();
		await upd('u-absent-due', { dueAt: day(25).toISOString() });
		const r = await row('u-absent-due');
		expect(r.notifyLeadDays).toBe('7');
		expect(Math.abs(r.leadArmedAt!.getTime() - before)).toBeLessThan(5000);
	});

	it('update with a changed dueAt re-arms', async () => {
		await seed('u-due');
		const before = Date.now();
		await upd('u-due', { dueAt: day(25).toISOString(), notifyLeadDays: '7' });
		const r = await row('u-due');
		expect(Math.abs(r.leadArmedAt!.getTime() - before)).toBeLessThan(5000);
	});

	it('update with a changed lead list re-arms', async () => {
		await seed('u-list');
		const before = Date.now();
		await upd('u-list', { notifyLeadDays: '2,7' });
		const r = await row('u-list');
		expect(r.notifyLeadDays).toBe('7,2');
		expect(Math.abs(r.leadArmedAt!.getTime() - before)).toBeLessThan(5000);
	});

	it('update re-saving the same minute leaves arming alone', async () => {
		await seed('u-minute', { dueAt: new Date(2030, 5, 20, 9, 0, 30) });
		await upd('u-minute', { dueAt: new Date(2030, 5, 20, 9, 0, 0).toISOString() });
		const r = await row('u-minute');
		expect(r.leadArmedAt).toEqual(new Date(2030, 0, 1));
	});

	it('update with nothing changed leaves arming alone (order-insensitive)', async () => {
		await seed('u-same', { notifyLeadDays: '7,2' });
		await upd('u-same', { notifyLeadDays: '2,7' });
		const r = await row('u-same');
		expect(r.notifyLeadDays).toBe('7,2');
		expect(r.leadArmedAt).toEqual(new Date(2030, 0, 1));
	});

	it('update with an empty field clears leads and arming', async () => {
		await seed('u-clear');
		await upd('u-clear', { notifyLeadDays: '' });
		const r = await row('u-clear');
		expect(r.notifyLeadDays).toBeNull();
		expect(r.leadArmedAt).toBeNull();
	});

	it('update rejects a too-long lead against the new recurrence', async () => {
		await seed('u-bad');
		const res = await upd('u-bad', {
			notifyLeadDays: '7',
			isRecurring: 'on',
			recurrenceUnit: 'week',
			recurrenceInterval: '1'
		});
		expect(res.status).toBe(400);
		expect((await row('u-bad')).notifyLeadDays).toBe('7');
	});
});

describe('reminders linked to a medication', () => {
	const other = 'rl-comp-other';
	beforeAll(async () => {
		await db
			.insert(schema.companions)
			.values({ id: other, name: 'Other' } as typeof schema.companions.$inferInsert);
	});
	let k = 0;
	async function med(companion = companionId, endedOn: string | null = null) {
		const id = `rl-med-${++k}`;
		await db.insert(schema.medications).values({
			id,
			companionId: companion,
			name: 'Carprofen',
			startedOn: '2026-01-01',
			endedOn
		});
		return id;
	}

	it('add links the reminder and redirects to the medication', async () => {
		const m = await med();
		await expect(
			call('add', base({ title: 'med-add', medicationId: m, returnTo: 'medication' }))
		).rejects.toMatchObject({
			status: 303,
			location: `/${companionId}/medications/${m}`
		});
		expect((await lastTitled('med-add'))?.medicationId).toBe(m);
	});

	it("add refuses another companion's medication with 404", async () => {
		const m = await med(other);
		const res = await call('add', base({ title: 'med-other', medicationId: m }));
		expect(res.status).toBe(404);
		expect(res.data?.error).toBe('Medication not found.');
		expect(await lastTitled('med-other')).toBeUndefined();
	});

	it('add refuses an ended medication with 400', async () => {
		const m = await med(companionId, '2020-01-01');
		const res = await call('add', base({ title: 'med-ended', medicationId: m }));
		expect(res.status).toBe(400);
		expect(res.data?.error).toBe('This medication has ended.');
		expect(await lastTitled('med-ended')).toBeUndefined();
	});

	it('add refuses a reminder due after the medication ends', async () => {
		// base() is due 2030-06-20.
		const m = await med(companionId, '2030-06-19');
		const res = await call('add', base({ title: 'med-late', medicationId: m }));
		expect(res.status).toBe(400);
		expect(res.data?.error).toBe('This reminder is due after the medication ends.');
		expect(await lastTitled('med-late')).toBeUndefined();
		const lastDay = await med(companionId, '2030-06-20');
		expect(await call('add', base({ title: 'med-last-day', medicationId: lastDay }))).toEqual({
			success: true
		});
	});

	it("load names each reminder's medication, and none for an unlinked one", async () => {
		const m = await med();
		await db
			.update(schema.medications)
			.set({ name: 'Rimadyl' })
			.where(eq(schema.medications.id, m));
		await db.insert(schema.reminders).values([
			{
				id: 'rl-load-linked',
				companionId,
				title: 'Dose',
				type: 'medication',
				dueAt: day(2),
				medicationId: m
			},
			{ id: 'rl-load-plain', companionId, title: 'Vet', type: 'vet', dueAt: day(3) }
		]);
		const data = (await load({
			params: { companionId },
			locals: { user: { id: 'rl-user', role: 'member' }, locale: 'en' },
			parent: async () => ({ companion: { id: companionId } })
		} as unknown as Parameters<typeof load>[0])) as {
			reminders: { id: string; medication: { id: string; name: string } | null }[];
		};
		const byId = new Map(data.reminders.map((r) => [r.id, r]));
		expect(byId.get('rl-load-linked')?.medication).toMatchObject({ id: m, name: 'Rimadyl' });
		expect(byId.get('rl-load-plain')?.medication).toBeNull();
	});

	it('add with an empty medicationId stores no link', async () => {
		await call('add', base({ title: 'med-none', medicationId: '' }));
		expect((await lastTitled('med-none'))?.medicationId).toBeNull();
	});

	async function linkedSeries(m: string, id: string) {
		await db.insert(schema.reminders).values({
			id,
			companionId,
			title: id,
			type: 'medication',
			dueAt: day(1),
			isRecurring: true,
			recurrenceUnit: 'day',
			recurrenceInterval: 1,
			seriesId: id,
			medicationId: m,
			loggedBy: 'rl-user'
		} as typeof schema.reminders.$inferInsert);
	}
	const dosesFor = (m: string) =>
		db.query.medicationDoses.findMany({ where: eq(schema.medicationDoses.medicationId, m) });

	it("restore removes only the restored occurrence's dose", async () => {
		const m = await med();
		await linkedSeries(m, 'rl-series');
		const first = completeReminder(await row('rl-series'), 'rl-user')!;
		const second = completeReminder(await row(first.nextReminderId!), 'rl-user')!;
		await db.insert(schema.medicationDoses).values({
			id: 'rl-manual',
			medicationId: m,
			givenAt: day(1),
			source: 'manual'
		});
		expect(await dosesFor(m)).toHaveLength(3);

		const res = await call('restore', { id: 'rl-series' });
		expect(res).toEqual({ restoreSuccess: true });
		expect((await row('rl-series')).completedAt).toBeNull();
		expect(
			await db.query.reminders.findFirst({ where: eq(schema.reminders.id, second.nextReminderId!) })
		).toBeUndefined();
		// The later occurrence is gone but its dose was really given: it stays,
		// unlinked, still marked as coming from a reminder.
		const left = await dosesFor(m);
		expect(left.map((d) => d.id).sort()).toEqual([second.doseId!, 'rl-manual'].sort());
		expect(left.find((d) => d.id === second.doseId)).toMatchObject({
			reminderId: null,
			source: 'reminder'
		});
	});

	it('restore unlinks the health event logged from the reminder', async () => {
		await db.insert(schema.reminders).values({
			id: 'rl-evlink',
			companionId,
			title: 'Checkup',
			type: 'vet',
			dueAt: day(1),
			completedAt: day(1),
			outcome: 'completed'
		} as typeof schema.reminders.$inferInsert);
		await db.insert(schema.healthEvents).values({
			id: 'rl-ev',
			companionId,
			type: 'vet_visit',
			title: 'Checkup',
			occurredAt: day(1),
			reminderId: 'rl-evlink'
		} as typeof schema.healthEvents.$inferInsert);

		expect(await call('restore', { id: 'rl-evlink' })).toEqual({ restoreSuccess: true });
		expect((await row('rl-evlink')).completedAt).toBeNull();
		const ev = await db.query.healthEvents.findFirst({
			where: eq(schema.healthEvents.id, 'rl-ev')
		});
		expect(ev).toBeDefined();
		expect(ev!.reminderId).toBeNull();
	});

	it("restore puts back only the restored occurrence's dose stock", async () => {
		const m = await med();
		await db
			.insert(schema.supplies)
			.values({ id: 'rl-supply', name: 'Pills', kind: 'counted', quantity: 10 });
		await db
			.update(schema.medications)
			.set({ supplyId: 'rl-supply' })
			.where(eq(schema.medications.id, m));
		await linkedSeries(m, 'rl-stock');
		const first = completeReminder(await row('rl-stock'), 'rl-user')!;
		const second = completeReminder(await row(first.nextReminderId!), 'rl-user')!;
		const stock = async () =>
			(await db.query.supplies.findFirst({ where: eq(schema.supplies.id, 'rl-supply') }))!.quantity;
		expect(await stock()).toBe(8);

		expect(await call('restore', { id: 'rl-stock' })).toEqual({ restoreSuccess: true });
		expect(await stock()).toBe(9);
		const uses = await db.query.supplyEvents.findMany({
			where: eq(schema.supplyEvents.supplyId, 'rl-supply')
		});
		expect(uses.map((u) => u.doseId)).toEqual([second.doseId]);
	});

	it('update refuses moving a dose reminder past the last day', async () => {
		const m = await med(companionId, '2030-06-19');
		await linkedSeries(m, 'rl-move');
		const late = await call('update', base({ id: 'rl-move', title: 'rl-move' }));
		expect(late.status).toBe(400);
		expect(late.data?.error).toBe('This reminder is due after the medication ends.');
		expect((await row('rl-move')).dueAt).toEqual(day(1));

		const lastDay = day(19);
		const ok = await call('update', base({ id: 'rl-move', dueAt: lastDay.toISOString() }));
		expect(ok).toEqual({ updateSuccess: true });
		expect((await row('rl-move')).dueAt).toEqual(lastDay);
	});

	it('update leaves the due date check alone when the date does not move', async () => {
		const m = await med(companionId, '2030-06-19');
		await linkedSeries(m, 'rl-keep');
		await db
			.update(schema.reminders)
			.set({ dueAt: day(25) })
			.where(eq(schema.reminders.id, 'rl-keep'));
		const res = await call(
			'update',
			base({ id: 'rl-keep', title: 'renamed', dueAt: day(25).toISOString() })
		);
		expect(res).toEqual({ updateSuccess: true });
		expect((await row('rl-keep')).title).toBe('renamed');
	});

	it('add stores no link for a non-medication type', async () => {
		const m = await med();
		await call('add', base({ title: 'link-vet', type: 'vet', medicationId: m }));
		expect((await lastTitled('link-vet'))?.medicationId).toBeNull();
	});

	it('add redirects to the medication only with returnTo=medication', async () => {
		const m = await med();
		await expect(
			call('add', base({ title: 'link-ret', medicationId: m, returnTo: 'medication' }))
		).rejects.toMatchObject({ status: 303, location: `/${companionId}/medications/${m}` });
		expect(await call('add', base({ title: 'link-stay', medicationId: m }))).toEqual({
			success: true
		});
		expect((await lastTitled('link-stay'))?.medicationId).toBe(m);
	});

	async function plain(id: string, over: Partial<typeof schema.reminders.$inferInsert> = {}) {
		await db.insert(schema.reminders).values({
			id,
			companionId,
			title: id,
			type: 'medication',
			dueAt: day(20),
			loggedBy: 'rl-user',
			...over
		} as typeof schema.reminders.$inferInsert);
	}
	const link = (id: string, over: Record<string, string> = {}) =>
		call('update', base({ id, title: id, ...over }));

	it('update links an unlinked reminder', async () => {
		const m = await med();
		await plain('lk-link');
		expect(await link('lk-link', { medicationId: m })).toEqual({ updateSuccess: true });
		expect((await row('lk-link')).medicationId).toBe(m);
	});

	it('update relinks and unlinks', async () => {
		const m = await med();
		const m2 = await med();
		await plain('lk-re', { medicationId: m });
		await link('lk-re', { medicationId: m2 });
		expect((await row('lk-re')).medicationId).toBe(m2);
		await link('lk-re', { medicationId: '' });
		expect((await row('lk-re')).medicationId).toBeNull();
	});

	it("update rejects another companion's medication", async () => {
		const m = await med(other);
		await plain('lk-other');
		const res = await link('lk-other', { medicationId: m });
		expect(res.status).toBe(404);
		expect((await row('lk-other')).medicationId).toBeNull();
	});

	it('update rejects linking an ended medication', async () => {
		const m = await med(companionId, '2020-01-01');
		await plain('lk-ended');
		const res = await link('lk-ended', { medicationId: m });
		expect(res.status).toBe(400);
		expect(res.data?.error).toBe('This medication has ended.');
		expect((await row('lk-ended')).medicationId).toBeNull();
	});

	it('update rejects a new link due after its end', async () => {
		const m = await med(companionId, '2030-06-19');
		await plain('lk-late');
		const res = await link('lk-late', { medicationId: m });
		expect(res.status).toBe(400);
		expect(res.data?.error).toBe('This reminder is due after the medication ends.');
		expect((await row('lk-late')).medicationId).toBeNull();
	});

	it('update keeps an unchanged link to an ended medication', async () => {
		const m = await med(companionId, '2020-01-01');
		await plain('lk-keep-ended', { medicationId: m });
		await db
			.update(schema.reminders)
			.set({ dueAt: day(20) })
			.where(eq(schema.reminders.id, 'lk-keep-ended'));
		expect(await link('lk-keep-ended', { medicationId: m })).toEqual({ updateSuccess: true });
		expect((await row('lk-keep-ended')).medicationId).toBe(m);
	});

	it('update without a medicationId field keeps the link', async () => {
		const m = await med();
		await plain('lk-absent', { medicationId: m });
		await call('update', base({ id: 'lk-absent', title: 'lk-absent', type: 'vet' }));
		expect((await row('lk-absent')).medicationId).toBe(m);
	});

	it('update unlinks when type leaves medication and the picker is empty', async () => {
		const m = await med();
		await plain('lk-type', { medicationId: m });
		await link('lk-type', { type: 'vet', medicationId: '' });
		expect((await row('lk-type')).medicationId).toBeNull();
		await plain('lk-type2', { type: 'medication', medicationId: m });
		await link('lk-type2', { type: 'vet', medicationId: m });
		expect((await row('lk-type2')).medicationId).toBe(m);
	});

	it('update refuses a different link under a non-medication type', async () => {
		const m = await med();
		const m2 = await med();
		await plain('lk-diff', { medicationId: m });
		await link('lk-diff', { type: 'vet', medicationId: m2 });
		expect((await row('lk-diff')).medicationId).toBeNull();
	});

	it('update keeps an existing link when resubmitted unchanged under another type', async () => {
		const m = await med();
		await plain('lk-other-type', { type: 'vet', medicationId: m });
		expect(await link('lk-other-type', { type: 'vet', medicationId: m })).toEqual({
			updateSuccess: true
		});
		expect((await row('lk-other-type')).medicationId).toBe(m);
	});

	it('update ignores medicationId on a completed reminder', async () => {
		const m = await med();
		const m2 = await med();
		await plain('lk-done', { medicationId: m, completedAt: day(1), outcome: 'completed' });
		await link('lk-done', { medicationId: m2 });
		expect((await row('lk-done')).medicationId).toBe(m);
		await link('lk-done', { medicationId: '' });
		expect((await row('lk-done')).medicationId).toBe(m);
		await link('lk-done', { type: 'vet', medicationId: '' });
		expect((await row('lk-done')).medicationId).toBe(m);
	});

	it('Done on a reminder linked by update writes a dose', async () => {
		const m = await med();
		await plain('lk-dose');
		await link('lk-dose', { medicationId: m });
		const res = completeReminder(await row('lk-dose'), 'rl-user')!;
		expect(res.doseId).toBeTruthy();
		const doses = await dosesFor(m);
		expect(doses).toHaveLength(1);
		expect(doses[0].reminderId).toBe('lk-dose');
	});

	it('restore carries the link of the deleted open occurrence', async () => {
		const m = await med();
		await plain('lk-rs', {
			dueAt: day(1),
			isRecurring: true,
			recurrenceUnit: 'day',
			recurrenceInterval: 1,
			seriesId: 'lk-rs'
		});
		const first = completeReminder(await row('lk-rs'), 'rl-user')!;
		const nextId = first.nextReminderId!;
		await call(
			'update',
			base({
				id: nextId,
				title: 'lk-rs',
				medicationId: m,
				dueAt: day(2).toISOString(),
				isRecurring: 'on',
				recurrenceUnit: 'day',
				recurrenceInterval: '1'
			})
		);
		expect((await row(nextId)).medicationId).toBe(m);

		expect(await call('restore', { id: 'lk-rs' })).toEqual({ restoreSuccess: true });
		expect((await row('lk-rs')).medicationId).toBe(m);
		expect((await row('lk-rs')).completedAt).toBeNull();
		expect(
			await db.query.reminders.findFirst({ where: eq(schema.reminders.id, nextId) })
		).toBeUndefined();
	});

	async function unlinkedNext(id: string, m: string) {
		await plain(id, {
			dueAt: day(1),
			isRecurring: true,
			recurrenceUnit: 'day',
			recurrenceInterval: 1,
			seriesId: id,
			medicationId: m
		});
		const first = completeReminder(await row(id), 'rl-user')!;
		const nextId = first.nextReminderId!;
		expect((await row(nextId)).medicationId).toBe(m);
		await call(
			'update',
			base({
				id: nextId,
				title: id,
				medicationId: '',
				dueAt: day(2).toISOString(),
				isRecurring: 'on',
				recurrenceUnit: 'day',
				recurrenceInterval: '1'
			})
		);
		expect((await row(nextId)).medicationId).toBeNull();
		return nextId;
	}

	it('restore carries an unlink', async () => {
		const m = await med();
		const nextId = await unlinkedNext('lk-rs3', m);
		expect(await dosesFor(m)).toHaveLength(1);
		expect(await call('restore', { id: 'lk-rs3' })).toEqual({ restoreSuccess: true });
		expect((await row('lk-rs3')).medicationId).toBeNull();
		expect((await row('lk-rs3')).completedAt).toBeNull();
		expect(await dosesFor(m)).toHaveLength(0);
		expect(
			await db.query.reminders.findFirst({ where: eq(schema.reminders.id, nextId) })
		).toBeUndefined();
	});

	it('restore of an unlinked series succeeds although the old medication ended', async () => {
		const m = await med();
		await unlinkedNext('lk-rs4', m);
		await db
			.update(schema.medications)
			.set({ endedOn: '2020-01-01' })
			.where(eq(schema.medications.id, m));
		expect(await call('restore', { id: 'lk-rs4' })).toEqual({ restoreSuccess: true });
		expect((await row('lk-rs4')).medicationId).toBeNull();
	});

	it('restore refuses when the carried link has ended', async () => {
		const m = await med();
		await plain('lk-rs2', {
			dueAt: day(1),
			isRecurring: true,
			recurrenceUnit: 'day',
			recurrenceInterval: 1,
			seriesId: 'lk-rs2'
		});
		const first = completeReminder(await row('lk-rs2'), 'rl-user')!;
		await db
			.update(schema.reminders)
			.set({ medicationId: m })
			.where(eq(schema.reminders.id, first.nextReminderId!));
		await db
			.update(schema.medications)
			.set({ endedOn: '2020-01-01' })
			.where(eq(schema.medications.id, m));
		const res = await call('restore', { id: 'lk-rs2' });
		expect(res.status).toBe(400);
		expect((await row('lk-rs2')).completedAt).not.toBeNull();
	});

	it('load lists active medications plus ended ones linked from open reminders', async () => {
		const comp = 'rl-comp-load';
		await db
			.insert(schema.companions)
			.values({ id: comp, name: 'Load' } as typeof schema.companions.$inferInsert);
		const mk = async (id: string, name: string, endedOn: string | null, dose: string | null) =>
			db
				.insert(schema.medications)
				.values({ id, companionId: comp, name, dose, startedOn: '2026-01-01', endedOn });
		await mk('ld-a', 'zeta', null, '5 mg');
		await mk('ld-b', 'Alpha', null, null);
		await mk('ld-c', 'ended-linked', '2020-01-01', null);
		await mk('ld-d', 'ended-unlinked', '2020-01-01', null);
		await mk('ld-e', 'ended-done', '2020-01-01', null);
		await db.insert(schema.reminders).values([
			{
				id: 'ld-r1',
				companionId: comp,
				title: 'x',
				type: 'medication',
				dueAt: day(2),
				medicationId: 'ld-c'
			},
			{
				id: 'ld-r2',
				companionId: comp,
				title: 'y',
				type: 'medication',
				dueAt: day(2),
				medicationId: 'ld-e',
				completedAt: day(1),
				outcome: 'completed'
			}
		]);
		const data = (await load({
			params: { companionId: comp },
			locals: { user: { id: 'rl-user', role: 'member' }, locale: 'en' },
			parent: async () => ({ companion: { id: comp } })
		} as unknown as Parameters<typeof load>[0])) as {
			medicationOptions: { id: string; name: string; dose: string | null; ended: boolean }[];
		};
		expect(data.medicationOptions).toEqual([
			{ id: 'ld-b', name: 'Alpha', dose: null, ended: false },
			{ id: 'ld-c', name: 'ended-linked', dose: null, ended: true },
			{ id: 'ld-a', name: 'zeta', dose: '5 mg', ended: false }
		]);
	});

	it('complete ignores Log event for a dose reminder', async () => {
		const m = await med();
		await linkedSeries(m, 'rl-and-event');
		const res = await call('complete', { id: 'rl-and-event', andEvent: '1' });
		expect(res).toEqual({ completeSuccess: true });
		expect((await row('rl-and-event')).completedAt).not.toBeNull();
		expect(await dosesFor(m)).toHaveLength(1);
	});

	it('complete still offers Log event for an unlinked reminder', async () => {
		await db.insert(schema.reminders).values({
			id: 'rl-plain-event',
			companionId,
			title: 'Checkup',
			type: 'vet',
			dueAt: day(1)
		});
		await expect(call('complete', { id: 'rl-plain-event', andEvent: '1' })).rejects.toMatchObject({
			status: 303
		});
	});

	it('restore is refused when the medication has ended', async () => {
		const m = await med();
		await linkedSeries(m, 'rl-ended');
		completeReminder(await row('rl-ended'), 'rl-user');
		await db
			.update(schema.medications)
			.set({ endedOn: '2020-01-01' })
			.where(eq(schema.medications.id, m));
		const res = await call('restore', { id: 'rl-ended' });
		expect(res.status).toBe(400);
		expect(res.data?.error).toBe('This medication has ended.');
		expect((await row('rl-ended')).completedAt).not.toBeNull();
		expect(await dosesFor(m)).toHaveLength(1);
	});
});
