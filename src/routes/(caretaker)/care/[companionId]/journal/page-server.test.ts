import { beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, schema } from '#lib/server/db/index.js';
import { MAX_JOURNAL_BODY_LEN } from '#lib/textLimits.js';
import { actions } from './+page.server';

const PET = 'cj-comp';
const USER = 'cj-user';

function save(body: string) {
	const fd = new FormData();
	fd.set('body', body);
	return actions.save({
		params: { companionId: PET },
		request: new Request('http://localhost/', { method: 'POST', body: fd }),
		locals: { user: { id: USER, role: 'caretaker' }, locale: 'en' }
	} as never);
}

describe('caretaker journal save', () => {
	beforeAll(async () => {
		await db
			.insert(schema.users)
			.values({ id: USER, username: USER, displayName: 'Care', role: 'caretaker' });
		await db
			.insert(schema.companions)
			.values({ id: PET, name: PET } as typeof schema.companions.$inferInsert);
		await db.insert(schema.companionCaretakers).values({ companionId: PET, userId: USER });
		const now = Date.now();
		await db.insert(schema.caretakerShifts).values({
			id: 'cj-shift',
			userId: USER,
			startAt: new Date(now - 3_600_000),
			endAt: new Date(now + 3_600_000)
		} as typeof schema.caretakerShifts.$inferInsert);
	});

	it('refuses a body over the limit and keeps the saved one', async () => {
		const max = 'x'.repeat(MAX_JOURNAL_BODY_LEN);
		expect(await save(max)).toEqual({ success: true });
		expect(await save(`${max}x`)).toMatchObject({
			status: 400,
			data: { error: `Journal entry is too long (max ${MAX_JOURNAL_BODY_LEN} characters).` }
		});
		const rows = await db.query.journalEntries.findMany({
			where: eq(schema.journalEntries.companionId, PET)
		});
		expect(rows.map((r) => r.body)).toEqual([max]);
	});
});
