import { describe, it, expect, beforeAll } from 'vitest';
import { db, schema } from '#lib/server/db/index.js';
import {
	parseCustomActivityForm,
	createCustomActivity,
	updateCustomActivity,
	archiveCustomActivity,
	unarchiveCustomActivity,
	listActiveCustomActivities,
	findCustomActivity,
	listManagedCustomActivities
} from './custom-activities';

function form(fields: Record<string, string>) {
	const fd = new FormData();
	for (const [k, v] of Object.entries(fields)) fd.set(k, v);
	return fd;
}

const base = { icon: null, instructions: null, hasDuration: true };

describe('parseCustomActivityForm', () => {
	it('rejects bad input', () => {
		expect(parseCustomActivityForm(form({ name: '  ' }))).toEqual({
			ok: false,
			error: 'nameRequired'
		});
		expect(parseCustomActivityForm(form({ name: 'x'.repeat(61) }))).toEqual({
			ok: false,
			error: 'nameTooLong'
		});
		expect(parseCustomActivityForm(form({ name: 'A', icon: 'xy' }))).toEqual({
			ok: false,
			error: 'iconInvalid'
		});
		expect(parseCustomActivityForm(form({ name: 'A', instructions: 'x'.repeat(5001) }))).toEqual({
			ok: false,
			error: 'instructionsTooLong'
		});
	});
	it('trims and nulls blanks, reads checkbox', () => {
		expect(
			parseCustomActivityForm(form({ name: ' Scent work ', icon: ' ', instructions: '  ' }))
		).toEqual({
			ok: true,
			value: { name: 'Scent work', icon: null, instructions: null, hasDuration: false }
		});
		const r = parseCustomActivityForm(
			form({ name: 'A', icon: '👃', instructions: ' hi ', hasDuration: 'on' })
		);
		expect(r).toEqual({
			ok: true,
			value: { name: 'A', icon: '👃', instructions: 'hi', hasDuration: true }
		});
	});
});

describe('custom activity CRUD', () => {
	beforeAll(async () => {
		await db.insert(schema.users).values({
			id: 'ca-u',
			username: 'ca-u',
			displayName: 'U',
			role: 'admin'
		} as typeof schema.users.$inferInsert);
	});

	it('detects case-insensitive duplicates and handles update/archive/unarchive', async () => {
		const a = await createCustomActivity('ca-u', { ...base, name: 'Scent Work' });
		expect(a.ok).toBe(true);
		expect(await createCustomActivity('ca-u', { ...base, name: 'scent work' })).toEqual({
			ok: false,
			error: 'duplicate'
		});
		const b = await createCustomActivity('ca-u', { ...base, name: 'Agility' });
		if (!a.ok || !b.ok) throw new Error('setup');
		expect(await updateCustomActivity(b.id, { ...base, name: 'SCENT WORK' })).toEqual({
			ok: false,
			error: 'duplicate'
		});
		expect(await updateCustomActivity(a.id, { ...base, name: 'SCENT WORK' })).toEqual({ ok: true });
		expect(await updateCustomActivity('nope', { ...base, name: 'Zzz' })).toEqual({
			ok: false,
			error: 'notFound'
		});

		expect(await archiveCustomActivity(a.id)).toEqual({ ok: true });
		expect(await archiveCustomActivity('nope')).toEqual({ ok: false, error: 'notFound' });
		const names = (await listActiveCustomActivities()).map((x) => x.name);
		expect(names).not.toContain('SCENT WORK');
		expect(names).toContain('Agility');
		expect((await findCustomActivity(a.id))?.archivedAt).toBeInstanceOf(Date);
		expect(await findCustomActivity('nope')).toBeNull();

		const c = await createCustomActivity('ca-u', { ...base, name: 'scent work' });
		expect(c.ok).toBe(true);
		expect(await unarchiveCustomActivity(a.id)).toEqual({ ok: false, error: 'duplicate' });
		expect(await unarchiveCustomActivity('nope')).toEqual({ ok: false, error: 'notFound' });
	});

	it('lists active sorted case-insensitively', async () => {
		await createCustomActivity('ca-u', { ...base, name: 'banana' });
		await createCustomActivity('ca-u', { ...base, name: 'Apple' });
		await createCustomActivity('ca-u', { ...base, name: 'cherry' });
		const names = (await listActiveCustomActivities()).map((x) => x.name);
		const sub = names.filter((n) => ['banana', 'Apple', 'cherry'].includes(n));
		expect(sub).toEqual(['Apple', 'banana', 'cherry']);
	});
});

describe('listManagedCustomActivities totals', () => {
	it('counts sessions, minutes and last logged', async () => {
		await db.insert(schema.companions).values({
			id: 'ca-c',
			name: 'Rex'
		} as typeof schema.companions.$inferInsert);
		const x = await createCustomActivity('ca-u', { ...base, name: 'Totals X' });
		const empty = await createCustomActivity('ca-u', { ...base, name: 'Totals Empty' });
		if (!x.ok || !empty.ok) throw new Error('setup');
		const t = (n: number) => new Date(n * 1000);
		const row = (
			id: string,
			dur: number | null,
			group: string | null,
			at: number
		): typeof schema.dailyEvents.$inferInsert => ({
			id,
			companionId: 'ca-c',
			type: 'other',
			durationMinutes: dur,
			eventGroupId: group,
			loggedAt: t(at),
			customActivityId: x.id
		});
		await db
			.insert(schema.dailyEvents)
			.values([
				row('ca-e1', 30, 'g1', 1000),
				row('ca-e2', 45, 'g1', 2000),
				row('ca-e3', 20, null, 3000),
				row('ca-e4', null, null, 5000)
			]);
		const all = await listManagedCustomActivities();
		const mx = all.find((m) => m.id === x.id)!;
		expect(mx.sessions).toBe(3);
		expect(mx.totalMinutes).toBe(65);
		expect(mx.lastLoggedAt).toEqual(t(5000));
		const me = all.find((m) => m.id === empty.id)!;
		expect(me.sessions).toBe(0);
		expect(me.totalMinutes).toBe(0);
		expect(me.lastLoggedAt).toBeNull();
	});
});
