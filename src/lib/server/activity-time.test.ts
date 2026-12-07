import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { db, schema } from '#lib/server/db/index.js';
import { loadActivityTime } from './activity-time';

// Weeks are bucketed by server-local day. Node re-reads TZ on assignment
// (tzset), so SQLite's 'localtime' and JS Date agree after this.
const ORIGINAL_TZ = process.env.TZ;
const setTz = (tz: string | undefined) => {
	if (tz === undefined) delete process.env.TZ;
	else process.env.TZ = tz;
};

const COMP = 'at-comp';
const OTHER_COMP = 'at-comp-2';
let seq = 0;

/** Local wall-clock time on a YYYY-MM-DD day. */
function at(ymd: string, hour = 12, minute = 0): Date {
	const [y, m, d] = ymd.split('-').map(Number);
	return new Date(y, m - 1, d, hour, minute);
}

async function log(
	companionId: string,
	type: (typeof schema.dailyEvents.$inferInsert)['type'],
	loggedAt: Date,
	durationMinutes: number | null,
	customActivityId: string | null = null
) {
	await db.insert(schema.dailyEvents).values({
		id: `at-ev-${++seq}`,
		companionId,
		type,
		durationMinutes,
		customActivityId,
		loggedAt
	});
}

beforeAll(async () => {
	setTz('America/New_York');
	await db.insert(schema.companions).values([
		{ id: COMP, name: 'Ein' },
		{ id: OTHER_COMP, name: 'Edward' }
	] as (typeof schema.companions.$inferInsert)[]);
	const now = new Date();
	await db.insert(schema.customActivities).values([
		{ id: 'ca-scent', name: 'Scent work', icon: '👃', createdAt: now, updatedAt: now },
		{
			id: 'ca-agility',
			name: 'Agility drills',
			icon: '🚧',
			createdAt: now,
			updatedAt: now,
			archivedAt: now
		}
	]);

	await log(COMP, 'walk', at('2026-11-30'), 30); // Monday
	await log(COMP, 'other', at('2026-12-06'), 45, 'ca-scent'); // Sunday
	await log(COMP, 'walk', at('2026-12-02'), null); // no duration
	await log(COMP, 'meal', at('2026-12-02'), 0); // zero duration
	await log(OTHER_COMP, 'walk', at('2026-12-01'), 90); // another companion
	// Sunday 23:30 in New York is already Monday in UTC; it stays in its local week.
	await log(COMP, 'play', at('2026-11-29', 23, 30), 20);
	await log(COMP, 'other', at('2026-10-20'), 25, 'ca-agility'); // archived activity
	await log(COMP, 'walk', at('2026-08-01'), 60); // older than 12 weeks
});

afterAll(() => setTz(ORIGINAL_TZ));

describe('loadActivityTime', () => {
	it('returns 12 weeks, oldest first, ending with the week of today (Monday start)', async () => {
		const data = await loadActivityTime(COMP, { today: '2026-12-06', weekStart: 1 });
		expect(data.weeks).toHaveLength(12);
		expect(data.weeks[0].start).toBe('2026-09-14');
		expect(data.weeks[11]).toEqual({
			start: '2026-11-30',
			minutes: { 'type:walk': 30, 'custom:ca-scent': 45 }
		});
		expect(data.weeks[10]).toEqual({ start: '2026-11-23', minutes: { 'type:play': 20 } });
	});

	it('splits Monday and Sunday into different weeks with a Sunday start', async () => {
		const data = await loadActivityTime(COMP, { today: '2026-12-06', weekStart: 0 });
		expect(data.weeks).toHaveLength(12);
		expect(data.weeks[11]).toEqual({ start: '2026-12-06', minutes: { 'custom:ca-scent': 45 } });
		expect(data.weeks[10]).toEqual({
			start: '2026-11-29',
			minutes: { 'type:walk': 30, 'type:play': 20 }
		});
	});

	it('ignores untimed entries, other companions and older weeks', async () => {
		const data = await loadActivityTime(COMP, { today: '2026-12-06', weekStart: 1 });
		const total = data.weeks.reduce(
			(sum, w) => sum + Object.values(w.minutes).reduce((a, b) => a + b, 0),
			0
		);
		expect(total).toBe(30 + 45 + 20 + 25);
		expect(data.series.map((s) => s.key)).not.toContain('type:meal');
	});

	it('lists built-ins first, then custom activities by name, archived ones included', async () => {
		const data = await loadActivityTime(COMP, { today: '2026-12-06', weekStart: 1 });
		expect(data.series).toEqual([
			{ key: 'type:walk', type: 'walk', customActivity: null },
			{ key: 'type:play', type: 'play', customActivity: null },
			{
				key: 'custom:ca-agility',
				type: 'other',
				customActivity: { name: 'Agility drills', icon: '🚧' }
			},
			{ key: 'custom:ca-scent', type: 'other', customActivity: { name: 'Scent work', icon: '👃' } }
		]);
		const agility = data.weeks.find((w) => w.minutes['custom:ca-agility']);
		expect(agility?.start).toBe('2026-10-19');
	});

	it('returns empty weeks for a companion with nothing timed', async () => {
		const data = await loadActivityTime('at-none', { today: '2026-12-06', weekStart: 1 });
		expect(data.weeks).toHaveLength(12);
		expect(data.weeks.every((w) => Object.keys(w.minutes).length === 0)).toBe(true);
		expect(data.series).toEqual([]);
	});
});
