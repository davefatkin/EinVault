import { test, expect } from '../lib/fixtures';
import { enableAndGetUrl } from '../lib/calendar';

// These tests mutate the shared asMember / asCaretaker user's calendar feed
// token (enable/regenerate/disable). Tests from this file may run in any
// order across workers (fullyParallel), but each worker has its own database,
// so the only shared state is within a worker — which enableAndGetUrl
// tolerates. Do NOT assume the feed is disabled at the start of a test.
test.describe('calendar feed', () => {
	test('member enable + fetch: 200 text/calendar with VCALENDAR wrapper', async ({
		asMember,
		app,
		browser
	}) => {
		const feedUrl = await enableAndGetUrl(asMember, '/settings');

		// URL shape
		expect(feedUrl).toMatch(/\/api\/calendar\/.+\/feed\.ics$/);

		// Cookieless GET
		const ctx = await browser.newContext({ baseURL: app.server.baseURL });
		const res = await ctx.request.get(feedUrl);
		expect(res.status()).toBe(200);
		expect(res.headers()['content-type']).toContain('text/calendar');
		const body = await res.text();
		expect(body).toContain('BEGIN:VCALENDAR');
		expect(body).toContain('END:VCALENDAR');
		await ctx.close();
	});

	test('wrong token returns 404', async ({ app, browser }) => {
		const ctx = await browser.newContext({ baseURL: app.server.baseURL });
		const res = await ctx.request.get('/api/calendar/not-a-real-token/feed.ics');
		expect(res.status()).toBe(404);
		await ctx.close();
	});

	test('type=reminder filter excludes health events', async ({ asMember, app, browser }) => {
		const feedUrl = await enableAndGetUrl(asMember, '/settings');
		const reminderUrl = feedUrl + '?type=reminder';

		const ctx = await browser.newContext({ baseURL: app.server.baseURL });
		const res = await ctx.request.get(reminderUrl);
		expect(res.status()).toBe(200);
		expect(res.headers()['content-type']).toContain('text/calendar');
		const body = await res.text();
		// health events carry "CATEGORIES:health" — should be absent when filtering by reminder
		expect(body).not.toContain('CATEGORIES:health');
		await ctx.close();
	});

	test('disable makes feed URL return 404', async ({ asMember, app, browser }) => {
		const feedUrl = await enableAndGetUrl(asMember, '/settings');

		// Confirm it works before disabling
		const ctx = await browser.newContext({ baseURL: app.server.baseURL });
		const before = await ctx.request.get(feedUrl);
		expect(before.status()).toBe(200);

		// Disable via the settings UI
		await asMember.getByRole('button', { name: 'Disable' }).click();

		// After disabling the same URL must 404
		const after = await ctx.request.get(feedUrl);
		expect(after.status()).toBe(404);
		await ctx.close();
	});

	test('old shifts export route is gone', async ({ app, browser }) => {
		const ctx = await browser.newContext({ baseURL: app.server.baseURL });
		const res = await ctx.request.get('/api/shifts/export.ics');
		expect(res.status()).toBe(404);
		await ctx.close();
	});

	test('caretaker feed: enable + fetch with type=shift returns VCALENDAR', async ({
		asCaretaker,
		app,
		browser
	}) => {
		const feedUrl = await enableAndGetUrl(asCaretaker, '/care/settings');

		// URL shape
		expect(feedUrl).toMatch(/\/api\/calendar\/.+\/feed\.ics$/);

		const shiftUrl = feedUrl + '?type=shift';
		const ctx = await browser.newContext({ baseURL: app.server.baseURL });
		const res = await ctx.request.get(shiftUrl);
		expect(res.status()).toBe(200);
		expect(res.headers()['content-type']).toContain('text/calendar');
		const body = await res.text();
		expect(body).toContain('BEGIN:VCALENDAR');
		expect(body).toContain('END:VCALENDAR');

		// The seeded caretaker has one active shift (started 1h ago, ends 8h from now).
		// getUpcomingShifts queries endAt >= now, so the active shift is included.
		expect(body).toContain('BEGIN:VEVENT');
		await ctx.close();
	});

	test.describe('feed details toggle', () => {
		const detailsBox = (page: import('@playwright/test').Page) =>
			page.getByRole('checkbox', { name: 'Include notes and locations' });
		const saved = (page: import('@playwright/test').Page) =>
			page.waitForResponse(
				(r) => r.url().includes('?/calendarDetails') && r.request().method() === 'POST'
			);
		const unfold = (body: string) => body.replace(/\r?\n[ \t]/g, '');

		test('ticking details keeps the revealed URL visible', async ({ asMember }) => {
			await enableAndGetUrl(asMember, '/settings');
			try {
				const box = detailsBox(asMember);
				const done = saved(asMember);
				await box.check();
				await done;
				await expect(asMember.locator('input[readonly].font-mono')).toBeVisible();
				await expect(box).toBeChecked();
			} finally {
				const box = detailsBox(asMember);
				if (await box.isChecked()) {
					const done = saved(asMember);
					await box.uncheck();
					await done;
				}
			}
		});

		test('details on adds notes to the feed, off removes them', async ({
			asMember,
			app,
			browser
		}) => {
			const marker = 'Two-week course of ear drops';
			await asMember.goto('/settings');
			const box = detailsBox(asMember);
			await expect(box).toBeVisible({ timeout: 15_000 });
			if (await box.isChecked()) {
				const done = saved(asMember);
				await box.uncheck();
				await done;
			}
			const feedUrl = await enableAndGetUrl(asMember, '/settings');
			const ctx = await browser.newContext({ baseURL: app.server.baseURL });
			try {
				const off = await ctx.request.get(feedUrl);
				expect(unfold(await off.text())).not.toContain(marker);

				let done = saved(asMember);
				await box.check();
				await done;
				const on = await ctx.request.get(feedUrl);
				expect(unfold(await on.text())).toContain(marker);

				done = saved(asMember);
				await box.uncheck();
				await done;
				const after = await ctx.request.get(feedUrl);
				expect(unfold(await after.text())).not.toContain(marker);
			} finally {
				if (await box.isChecked()) {
					const done = saved(asMember);
					await box.uncheck();
					await done;
				}
				await ctx.close();
			}
		});
	});
});
