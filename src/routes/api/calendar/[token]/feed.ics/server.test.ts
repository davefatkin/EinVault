import { describe, it, expect, beforeAll } from 'vitest';
import { db, schema } from '#lib/server/db/index.js';
import { enableFeedToken, setFeedDetails } from '#lib/server/calendarToken.js';
import { GET } from './+server';

function call(token: string) {
	return GET({
		params: { token },
		url: new URL('http://localhost/api/calendar/x/feed.ics'),
		locals: { locale: 'en' }
	} as unknown as Parameters<typeof GET>[0]);
}

describe('calendar feed endpoint details', () => {
	beforeAll(async () => {
		await db.insert(schema.users).values([
			{ id: 'feed-care', username: 'feed-care', displayName: 'C', role: 'caretaker' },
			{ id: 'feed-mem', username: 'feed-mem', displayName: 'M', role: 'member' }
		]);
		await db.insert(schema.companions).values({ id: 'feed-comp', name: 'Rex' });
		await db
			.insert(schema.companionCaretakers)
			.values({ companionId: 'feed-comp', userId: 'feed-care' });
		await db.insert(schema.healthEvents).values({
			id: 'feed-h',
			companionId: 'feed-comp',
			type: 'vet_visit',
			title: 'Checkup',
			notes: 'secret note',
			occurredAt: new Date()
		});
	});

	it('never gives a caretaker notes, even with the flag stored', async () => {
		const token = await enableFeedToken('feed-care');
		await setFeedDetails('feed-care', true);
		const body = await (await call(token)).text();
		expect(body).toContain('Checkup');
		expect(body).not.toContain('DESCRIPTION');
		expect(body).not.toContain('secret note');
	});

	it('gives a member with the flag notes', async () => {
		const token = await enableFeedToken('feed-mem');
		await setFeedDetails('feed-mem', true);
		const body = await (await call(token)).text();
		expect(body).toContain('secret note');
	});
});
