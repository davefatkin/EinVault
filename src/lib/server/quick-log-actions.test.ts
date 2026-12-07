import { describe, it, expect, beforeAll } from 'vitest';
import { db, schema } from '#lib/server/db/index.js';
import { handleQuickLogCreate, handleQuickLogUndo } from './quick-log-actions';
import { createCustomActivity } from '#lib/server/custom-activities.js';
import { listQuickLogs } from './quick-logs';

const USER = { id: 'qa-user', role: 'member' as const };

function post(fields: [string, string][]) {
	const body = new URLSearchParams(fields);
	return new Request('http://localhost/', {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body
	});
}

describe('quick log form parsing', () => {
	beforeAll(async () => {
		await db.insert(schema.users).values({
			id: USER.id,
			username: USER.id,
			displayName: 'U',
			role: 'member'
		} as typeof schema.users.$inferInsert);
		await db.insert(schema.companions).values({
			id: 'qa-dog',
			name: 'Dog',
			species: 'dog'
		} as typeof schema.companions.$inferInsert);
		await db.insert(schema.companions).values({
			id: 'qa-dog2',
			name: 'Dog2',
			species: 'dog'
		} as typeof schema.companions.$inferInsert);
		await db.insert(schema.medications).values([
			{ id: 'qa-med', companionId: 'qa-dog', name: 'Pill', startedOn: '2020-01-01' },
			{ id: 'qa-med2', companionId: 'qa-dog2', name: 'Other', startedOn: '2020-01-01' }
		] as (typeof schema.medications.$inferInsert)[]);
	});

	const refused = async (name: string, fields: [string, string][]) => {
		const res = (await handleQuickLogCreate(
			USER,
			post([['name', name], ['companionIds', 'qa-dog'], ...fields]),
			'en'
		)) as { status: number; data: { quickLogError: string } };
		expect(res.status).toBe(400);
		expect((await listQuickLogs(USER.id)).some((q) => q.name === name)).toBe(false);
		return res.data.quickLogError;
	};

	it("refuses a dose whose companion isn't selected", async () => {
		expect(
			await refused('Wrong dog', [
				['items[0].kind', 'activity'],
				['items[0].type', 'meal'],
				['items[1].kind', 'dose'],
				['items[1].medicationId', 'qa-med2']
			])
		).toBe('A medication needs its companion selected.');
	});

	it('refuses the same medication twice', async () => {
		expect(
			await refused('Twice', [
				['items[0].kind', 'activity'],
				['items[0].type', 'meal'],
				['items[1].kind', 'dose'],
				['items[1].medicationId', 'qa-med'],
				['items[2].kind', 'dose'],
				['items[2].medicationId', 'qa-med']
			])
		).toBe('Each medication can only be added once.');
	});

	it('refuses more than 20 items', async () => {
		const items = (n: number) =>
			Array.from({ length: n }, (_, i): [string, string][] => [
				[`items[${i}].kind`, 'activity'],
				[`items[${i}].type`, 'meal']
			]).flat();
		expect(await refused('Too many', items(21))).toBe('A quick log can have at most 20 items.');
		const res = await handleQuickLogCreate(
			USER,
			post([['name', 'Twenty'], ['companionIds', 'qa-dog'], ...items(20)]),
			'en'
		);
		expect(res).toEqual({ quickLogSaved: true });
	});

	it('refuses the old single-type encoding', async () => {
		const res = (await handleQuickLogCreate(
			USER,
			post([
				['name', 'Legacy'],
				['companionIds', 'qa-dog'],
				['type', 'walk']
			]),
			'en'
		)) as { status: number; data: { quickLogError: string } };
		expect(res.status).toBe(400);
		expect(res.data.quickLogError).toBe('Add at least one activity.');
	});

	it('parses indexed items in submit order', async () => {
		const res = await handleQuickLogCreate(
			USER,
			post([
				['name', 'Indexed'],
				['companionIds', 'qa-dog'],
				['items[0].kind', 'activity'],
				['items[0].type', 'bathroom'],
				['items[0].subtypes', 'pee'],
				['items[1].kind', 'dose'],
				['items[1].medicationId', 'qa-med'],
				['items[2].kind', 'activity'],
				['items[2].type', 'meal'],
				['items[2].note', ' kibble ']
			]),
			'en'
		);
		expect(res).toEqual({ quickLogSaved: true });
		const q = (await listQuickLogs(USER.id)).find((x) => x.name === 'Indexed')!;
		expect(q.items.map((i) => i.kind)).toEqual(['activity', 'dose', 'activity']);
		expect(q.items[0]).toMatchObject({ type: 'bathroom', subtypes: ['pee'] });
		expect(q.items[2]).toMatchObject({ type: 'meal', note: 'kibble' });
	});

	it('rejects indexed items with only a dose', async () => {
		const res = (await handleQuickLogCreate(
			USER,
			post([
				['name', 'Dose only'],
				['companionIds', 'qa-dog'],
				['items[0].kind', 'dose'],
				['items[0].medicationId', 'qa-med']
			]),
			'en'
		)) as { status: number; data: { quickLogError: string } };
		expect(res.status).toBe(400);
		expect(res.data.quickLogError).toBe('Add at least one activity.');
	});
});

describe('quick log custom activity items', () => {
	it('parses a custom choice and refuses an unknown one', async () => {
		const created = await createCustomActivity(USER.id, {
			name: 'Agility',
			icon: null,
			instructions: null,
			hasDuration: true
		});
		if (!created.ok) throw new Error('seed failed');
		const fields = (choice: string, name: string): [string, string][] => [
			['name', name],
			['companionIds', 'qa-dog'],
			['items[0].kind', 'activity'],
			['items[0].type', choice],
			['items[0].durationMinutes', '25']
		];
		expect(
			await handleQuickLogCreate(USER, post(fields(`custom:${created.id}`, 'Ag')), 'en')
		).toEqual({
			quickLogSaved: true
		});
		const saved = (await listQuickLogs(USER.id)).find((q) => q.name === 'Ag')!;
		expect(saved.items[0]).toMatchObject({ customActivityId: created.id, durationMinutes: 25 });

		const res = (await handleQuickLogCreate(USER, post(fields('custom:missing', 'Bad')), 'en')) as {
			status: number;
			data: { quickLogError: string };
		};
		expect(res.status).toBe(400);
		expect(res.data.quickLogError).toBe("That custom activity doesn't exist.");
	});
});

describe('quick log undo parsing', () => {
	const undo = (run: string) => handleQuickLogUndo(USER, post([['run', run]]), 'en');
	const ok = { eventIds: ['e1'], doses: [], skipped: [] };
	const dose = { doseId: 'd', medicationId: 'm', companionId: 'c', completedReminderId: null };

	it('accepts a run and has nothing to do for unknown ids', async () => {
		expect(await undo(JSON.stringify(ok))).toEqual({ quickLogUndone: 0 });
		expect(await undo(JSON.stringify({ ...ok, doses: [dose] }))).toEqual({ quickLogUndone: 0 });
	});

	it('rejects anything not shaped like a run', async () => {
		for (const bad of [
			'',
			'not json',
			'null',
			'[]',
			JSON.stringify({ ...ok, eventIds: [1] }),
			JSON.stringify({ ...ok, doses: [{ ...dose, doseId: 5 }] }),
			JSON.stringify({ ...ok, doses: [{ ...dose, completedReminderId: 1 }] }),
			JSON.stringify({ ...ok, skipped: 'x' }),
			JSON.stringify({ eventIds: [], doses: [] })
		]) {
			const res = (await undo(bad)) as { status?: number; data?: { quickLogError?: string } };
			expect(res.status, bad).toBe(400);
			expect(res.data?.quickLogError).toBe('Invalid request body.');
		}
	});
});
