import { test as base } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '../lib/fixtures';
import { createSeededDbNoShift, SEED } from '../lib/seed';
import { startAppServer, type AppServer } from '../lib/app-server';
import {
	insertMedication,
	insertCountedSupply,
	insertDoseReminder,
	deleteMedications,
	deleteSupplies,
	deleteReminders,
	dosesFor,
	endMedication
} from '../lib/medications';
import { todayUTC } from '../lib/dates';
import { pdfUpload, pngUpload } from '../lib/files';
import { waitForHydration } from '../lib/hydration';
import {
	createIncidentViaUi,
	deleteIncidentViaUi,
	waitForCreatedIncidentId
} from '../lib/incidents';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');
const EIN = 'seed-comp-ein';
const EDWARD = 'seed-comp-edward';
const JULIA = 'seed-comp-julia';

/**
 * POST a care-page form action and force SvelteKit's JSON action response
 * (see actions.js `is_action_json_request`) so a fail() surfaces as a JSON
 * body `{ type: 'failure', status, data }` — form actions always respond
 * HTTP 200 for `fail()` in this mode, so the real status lives in the body.
 * Origin must match the server for SvelteKit's CSRF check to pass.
 */
async function postCareAction(
	page: import('@playwright/test').Page,
	baseURL: string,
	companionId: string,
	action: 'complete' | 'skip',
	id: string
) {
	const res = await page.request.post(`/care/${companionId}?/${action}`, {
		headers: { Origin: baseURL, Accept: 'application/json' },
		form: { id }
	});
	const body = await res.json();
	return { res, body };
}

const schedulesSection = (page: import('@playwright/test').Page) =>
	page
		.locator('section')
		.filter({ has: page.getByRole('heading', { name: 'Schedules', exact: true }) });

test.describe('caretaker', () => {
	test('dashboard redirect + on-shift indicator', async ({ asCaretaker }) => {
		await asCaretaker.goto('/care');

		// /care redirects to the first assigned companion: Ein
		await expect(asCaretaker).toHaveURL(new RegExp(EIN), { timeout: 10_000 });

		// On-shift banner renders because the seeded shift is active (started 1h ago)
		// The banner text starts with the i18n key 'layout.caretaker.onShift' = "On shift, ends"
		await expect(asCaretaker.getByText(/On shift, ends/i)).toBeVisible({ timeout: 8_000 });
	});

	test('unassigned companion blocked', async ({ asCaretaker }) => {
		// The load() in both the companion overview and log pages calls:
		//   if (!companions.find((c) => c.id === params.companionId)) error(403, ...)
		// companions is the list from the parent layout (assigned companions only).
		// Edward is NOT assigned to seed-caretaker, so a 403 error page is returned.
		await asCaretaker.goto(`/care/${EDWARD}/log`);

		// The load() guard calls error(403, ...) — SvelteKit renders an error page.
		// The URL stays on the requested path (error rendered in-place, no redirect).
		// Assert a 403-style indicator is visible (status code or the server message).
		await expect(asCaretaker.getByText(/403|not assigned/i)).toBeVisible({ timeout: 8_000 });
	});

	test('complete action rejects an unassigned companion even while on shift', async ({
		app,
		asCaretaker
	}) => {
		// seed-caretaker is on shift (see the dashboard test above) but is only
		// assigned to Ein, not Edward — the actions' own guard (not just load())
		// must reject this, otherwise a POST could bypass the page-level 403.
		const { res, body } = await postCareAction(
			asCaretaker,
			app.server.baseURL,
			EDWARD,
			'complete',
			'seed-reminder-edward-overdue'
		);
		expect(res.status()).toBe(403); // Kit 3 sends the fail() status as the HTTP status
		expect(body.type).toBe('failure');
		expect(body.status).toBe(403);
	});

	test('skip action rejects an unassigned companion even while on shift', async ({
		app,
		asCaretaker
	}) => {
		const { res, body } = await postCareAction(
			asCaretaker,
			app.server.baseURL,
			EDWARD,
			'skip',
			'seed-reminder-edward-recurring'
		);
		expect(res.status()).toBe(403);
		expect(body.type).toBe('failure');
		expect(body.status).toBe(403);
	});

	test('log activity', async ({ asCaretaker }) => {
		await asCaretaker.goto(`/care/${EIN}/log`);

		// The log page renders the quick-log form when on shift.
		// Activity type pills: 'Walk' is selected by default ($state('walk')).
		// The label text rendered by TYPE_PILL_LABELS is "🦮 Walk" (icon + label).
		// Locate the radio input for walk and assert it is already checked, or
		// just click the pill label to be certain.
		const walkPill = asCaretaker.locator('label').filter({ hasText: /Walk/i }).first();
		await walkPill.click();

		// Pick 30-minute quick button
		await asCaretaker.getByRole('button', { name: '30 min', exact: true }).click();

		// Fill notes
		const notesField = asCaretaker.locator('textarea[name="notes"]');
		await notesField.fill('e2e-walk-note');

		// Submit
		await asCaretaker.getByRole('button', { name: /Log/i }).click();

		// Success banner (page.log.activityLogged = "✓ Activity logged!")
		await expect(asCaretaker.getByText('✓ Activity logged!')).toBeVisible({ timeout: 10_000 });

		// The entry must appear in the "Today so far" list
		await expect(
			asCaretaker
				.locator('text=e2e-walk-note')
				.or(asCaretaker.locator('[class*="Badge"]').filter({ hasText: /walk/i }))
		).toBeVisible({ timeout: 8_000 });
	});

	test('log a custom activity with its instructions', async ({ asCaretaker }) => {
		const note = `e2e-care-scent-${Date.now().toString(36)}`;
		await asCaretaker.goto(`/care/${EIN}/log`);
		await waitForHydration(asCaretaker);
		const form = asCaretaker.locator('form', {
			has: asCaretaker.locator('textarea[name="notes"]')
		});
		await expect(form.locator('label').filter({ hasText: 'Tooth brushing' })).toBeVisible();
		await form.locator('label').filter({ hasText: 'Scent work' }).click();
		await form.getByText('How to', { exact: true }).click();
		await expect(form.getByRole('link', { name: 'this beginner guide' })).toBeVisible();

		await form.locator('textarea[name="notes"]').fill(note);
		await form.getByRole('button', { name: /^Log / }).click();
		await expect(asCaretaker.getByText('✓ Activity logged!')).toBeVisible({ timeout: 10_000 });
		const row = asCaretaker.locator('div.border-b').filter({ hasText: note });
		await expect(row.getByText('Scent work')).toBeVisible();
		await expect(row.getByText('👃')).toBeVisible();
	});

	test('member sees caretaker journal entry', async ({ asCaretaker, asMember }) => {
		const today = todayUTC();

		// Caretaker opens their care journal for Julia. Not Ein: other specs sharing
		// this worker's DB (the API journal upsert) write Ein's entry for today as
		// the member, which would make Jet the author and hide "edited by Jet".
		// The care journal page is at /care/{companionId}/journal and works on today's date.
		await asCaretaker.goto(`/care/${JULIA}/journal`);
		await waitForHydration(asCaretaker);

		// The journal textarea has name="body"; the MarkdownTextarea renders a <textarea>
		const bodyField = asCaretaker.locator('textarea[name="body"]');
		await bodyField.fill('e2e-caretaker-journal');

		// Wait for autosave ("✓ Saved" indicator — page.journal.caretaker.savedStatus)
		await expect(asCaretaker.getByText('✓ Saved')).toBeVisible({ timeout: 10_000 });

		// Member views the journal entry for the same companion + date via the app route.
		// The app [date] journal page renders the body in a raw <textarea> (no name attr)
		// in write mode. Locate by placeholder substring.
		await asMember.goto(`/${JULIA}/journal/${today}`);
		await waitForHydration(asMember);
		await expect(asMember.locator('textarea').first()).toHaveValue('e2e-caretaker-journal', {
			timeout: 10_000
		});

		// Member edits the caretaker's entry; the care journal then shows the
		// editor attribution next to the original author (#24).
		await asMember.locator('textarea').first().fill('e2e-member-edit');
		await asMember.locator('h1').first().click();
		await expect(asMember.getByText('✓ Saved')).toBeVisible({ timeout: 10_000 });

		await asCaretaker.goto(`/care/${JULIA}/journal`);
		await expect(asCaretaker.getByText(/edited by Jet/)).toBeVisible({
			timeout: 10_000
		});
	});

	test('journal autosave reports a signed-out save and retries after sign-in (#318)', async ({
		asCaretaker
	}) => {
		await asCaretaker.goto(`/care/${JULIA}/journal`);
		await waitForHydration(asCaretaker);

		// Drop the session cookie in this context only; the server session stays
		// valid, so restoring the cookie stands in for signing in again.
		const cookies = await asCaretaker.context().cookies();
		await asCaretaker.context().clearCookies();

		const bodyField = asCaretaker.locator('textarea[name="body"]');
		await bodyField.fill('e2e-caretaker-signed-out');
		await expect(asCaretaker.getByText('Signed out, not saved')).toBeVisible({ timeout: 10_000 });

		await asCaretaker.context().addCookies(cookies);
		await asCaretaker.evaluate(() => window.dispatchEvent(new Event('focus')));
		await expect(asCaretaker.getByText('✓ Saved')).toBeVisible({ timeout: 10_000 });

		await asCaretaker.reload();
		await expect(bodyField).toHaveValue('e2e-caretaker-signed-out');
	});

	test('caretaker journal media: upload, lightbox, delete with confirmation', async ({
		asCaretaker
	}) => {
		// Julia: other specs on this worker write Ein's entry for today as the member.
		await asCaretaker.goto(`/care/${JULIA}/journal`);
		await waitForHydration(asCaretaker);

		const thumbs = asCaretaker.locator('div.group img[src*="/api/photos/journal/"]');
		const before = await thumbs.count();

		await asCaretaker
			.locator('input[type="file"][name="photos"]')
			.first()
			.setInputFiles(pngUpload('care-photo.png'));
		await expect(thumbs).toHaveCount(before + 1, { timeout: 15_000 });

		// The caretaker page gains the lightbox with the shared MediaManager.
		await thumbs.last().click();
		const lightbox = asCaretaker.locator('[role="dialog"][aria-modal="true"]');
		await expect(lightbox).toBeVisible({ timeout: 5_000 });
		await asCaretaker.keyboard.press('Escape');
		await expect(lightbox).toHaveCount(0);

		// Delete now asks for confirmation (it used to delete immediately).
		const container = asCaretaker
			.locator('div.group')
			.filter({ has: asCaretaker.locator('img[src*="/api/photos/journal/"]') })
			.last();
		await container.hover();
		await container.getByRole('button', { name: 'Delete media' }).click();
		const confirm = asCaretaker.locator('[role="dialog"]');
		await expect(confirm).toBeVisible();
		await confirm.getByRole('button', { name: 'Delete', exact: true }).click();

		await expect(thumbs).toHaveCount(before, { timeout: 5_000 });
		await asCaretaker.reload();
		await expect(thumbs).toHaveCount(before, { timeout: 5_000 });
	});

	test('caretaker app-route bounce', async ({ asCaretaker }) => {
		// The (app) layout load() checks role === 'caretaker' and redirects to /care.
		await asCaretaker.goto(`/${EIN}/health`);

		// Must end up at /care (or a sub-path like /care/{companionId})
		await expect(asCaretaker).toHaveURL(/\/care/, { timeout: 10_000 });

		// Must NOT be on the requested app route
		await expect(asCaretaker).not.toHaveURL(new RegExp(`/${EIN}/health`));
	});

	test('care page is action-first with a quick-log deep link', async ({ asCaretaker }) => {
		await asCaretaker.goto(`/care/${EIN}`);
		// Scope to the quick-log section by its heading text to avoid collisions
		const quickLogSection = asCaretaker.locator('section').filter({ hasText: 'Quick log' });
		const walkQuick = quickLogSection.getByRole('link', { name: /walk/i });
		await expect(walkQuick).toBeVisible({ timeout: 8_000 });
		await walkQuick.click();
		await expect(asCaretaker).toHaveURL(/\/log\?type=walk/, { timeout: 8_000 });
	});

	test('care page shows a Schedules section with one card per set schedule', async ({
		asCaretaker
	}) => {
		await asCaretaker.goto(`/care/${EIN}`);
		const schedules = schedulesSection(asCaretaker);
		await expect(schedules.getByRole('heading', { name: 'Schedules' })).toBeVisible({
			timeout: 8_000
		});
		// Ein has feeding and walk schedules set → both cards render. Medications
		// have their own card now.
		await expect(schedules.getByText('Half cup of kibble at 7am and 6pm.')).toBeVisible();
		await expect(
			schedules.getByText('Two short walks, after breakfast and before dark.')
		).toBeVisible();
	});

	test('schedule card and activity icons follow the species', async ({ asCaretaker }) => {
		// Dog keeps the walk schedule card.
		await asCaretaker.goto(`/care/${EIN}`);
		const einSchedules = schedulesSection(asCaretaker);
		await expect(einSchedules.locator('p', { hasText: 'Walk Schedule' })).toContainText('🦮');

		// Cat gets the routine card instead.
		await asCaretaker.goto(`/care/${JULIA}`);
		const juliaSchedules = schedulesSection(asCaretaker);
		await expect(juliaSchedules.locator('p', { hasText: 'Routine' })).toContainText('🐈');
		await expect(juliaSchedules.getByText('Walk Schedule')).toHaveCount(0);
		await expect(
			juliaSchedules.getByText(
				'Wand-toy session every evening. Scoop the litter morning and night.'
			)
		).toBeVisible();

		// A cat walk renders with the cat icon in today's activity.
		await asCaretaker.goto(`/care/${JULIA}/log?type=walk`);
		await asCaretaker.locator('textarea[name="notes"]').fill('e2e cat harness walk');
		await asCaretaker.getByRole('button', { name: /^Log / }).click();
		await expect(asCaretaker.getByText(/Activity logged/)).toBeVisible();

		await asCaretaker.goto(`/care/${JULIA}`);
		const row = asCaretaker.getByRole('button', { name: /e2e cat harness walk/ });
		await expect(row).toBeVisible();
		await expect(row.locator('span').first()).toHaveText('🐈');
	});
});

// Caretaker side of incidents (#282). The member creates (or the caretaker
// logs) an incident per test and the member deletes it in `finally`, so no open
// incident outlives the test (it would put a banner on other specs' pages).
test.describe('caretaker incidents', () => {
	const unique = (label: string) => `e2e-care-inc-${label}-${Date.now().toString(36)}`;
	const banner = (page: import('@playwright/test').Page) =>
		page.getByRole('region', { name: 'Open incidents' });
	const mediaBase = (companionId: string, id: string) =>
		`/api/companions/${companionId}/incidents/${id}/media`;

	async function addCareUpdate(page: import('@playwright/test').Page, body: string, file?: string) {
		await page.getByRole('button', { name: 'Update', exact: true }).click();
		const dialog = page.getByRole('dialog');
		// Caretaker updates are "now": no time field.
		await expect(dialog.locator('input[name="occurredAt"]')).toHaveCount(0);
		await dialog.locator('textarea[name="body"]').fill(body);
		if (file) await dialog.locator('#new-update-files').setInputFiles(pngUpload(file));
		await dialog.getByRole('button', { name: 'Save update' }).click();
		await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 15_000 });
		await expect(page.getByText(body)).toBeVisible();
	}

	test('caretaker sees the open incident banner and opens the incident', async ({
		asMember,
		asCaretaker
	}) => {
		const title = unique('banner');
		let id: string | undefined;
		try {
			id = await createIncidentViaUi(asMember, EIN, { title, severity: 'moderate' });

			await asCaretaker.goto(`/care/${EIN}`);
			const strip = banner(asCaretaker);
			await expect(strip).toContainText(title);
			await expect(strip).toContainText('Moderate');
			await expect(strip).toContainText('Day 1');
			await strip.getByRole('link', { name: new RegExp(title) }).click();
			await expect(asCaretaker).toHaveURL(new RegExp(`/care/${EIN}/incidents/${id}$`));

			await expect(asCaretaker.getByRole('heading', { level: 1, name: title })).toBeVisible();
			await expect(asCaretaker.getByRole('button', { name: 'Update', exact: true })).toBeVisible();
			// Owner-only actions are absent.
			await expect(asCaretaker.getByRole('button', { name: 'Mark resolved' })).toHaveCount(0);
			await expect(asCaretaker.getByRole('button', { name: 'Link vet visit' })).toHaveCount(0);
			await expect(asCaretaker.getByRole('button', { name: 'Attach document' })).toHaveCount(0);
			await expect(asCaretaker.getByTestId('incident-edit')).toHaveCount(0);
			await expect(asCaretaker.getByTestId('incident-delete')).toHaveCount(0);
		} finally {
			if (id) await deleteIncidentViaUi(asMember, EIN, id);
		}
	});

	test('caretaker on shift adds an update with a photo', async ({ app, asMember, asCaretaker }) => {
		const body = `Ate breakfast, limping less ${Date.now().toString(36)}`;
		let id: string | undefined;
		try {
			id = await createIncidentViaUi(asMember, EIN, { title: unique('update') });

			await asCaretaker.goto(`/care/${EIN}/incidents/${id}`);
			await waitForHydration(asCaretaker);
			await addCareUpdate(asCaretaker, body, 'care-limp.png');
			await expect(asCaretaker.locator('img[alt="care-limp.png"]').first()).toBeVisible({
				timeout: 10_000
			});
			// Their own update from today is editable.
			const item = asCaretaker.locator('[id^="update-"]').filter({ hasText: body });
			await expect(item.getByRole('button', { name: 'Edit' })).toBeVisible();
			const updateId = (await item.getAttribute('id'))!.slice('update-'.length);

			// The member sees it on the owner incident page.
			await asMember.goto(`/${EIN}/health/incidents/${id}`);
			await expect(asMember.getByText(body)).toBeVisible();
			await expect(asMember.locator('img[alt="care-limp.png"]').first()).toBeVisible();

			// A photo the member adds to the caretaker's update is not the
			// caretaker's to delete, even on their own update.
			const up = await asMember.request.post(
				`${mediaBase(EIN, id)}?updateId=${encodeURIComponent(updateId)}`,
				{
					headers: { Origin: app.server.baseURL },
					multipart: { file: pngUpload('owner-added.png') }
				}
			);
			expect(up.status()).toBe(200);
			const { id: mediaId } = await up.json();
			const del = await asCaretaker.request.delete(
				`${mediaBase(EIN, id)}?mediaId=${encodeURIComponent(mediaId)}`,
				{ headers: { Origin: app.server.baseURL } }
			);
			expect(del.status()).toBe(403);
			// Nor can they delete the update and take the member's photo with it.
			const delUpdate = await asCaretaker.request.post(
				`/care/${EIN}/incidents/${id}?/deleteUpdate`,
				{
					headers: { Origin: app.server.baseURL, Accept: 'application/json' },
					form: { updateId }
				}
			);
			expect(delUpdate.status()).toBe(403);
		} finally {
			if (id) await deleteIncidentViaUi(asMember, EIN, id);
		}
	});

	test('caretaker logs a new incident', async ({ asMember, asCaretaker }) => {
		const title = unique('log');
		let id: string | undefined;
		try {
			await asCaretaker.goto(`/care/${EIN}`);
			await waitForHydration(asCaretaker);
			await asCaretaker.getByRole('link', { name: 'Log incident' }).click();
			await expect(asCaretaker).toHaveURL(new RegExp(`/care/${EIN}/incidents/new$`));
			await waitForHydration(asCaretaker);
			// Caretakers log "now": no start field.
			await expect(asCaretaker.locator('#incident-start')).toHaveCount(0);
			await asCaretaker.locator('#incident-title').fill(title);
			await asCaretaker.locator('#incident-severity').selectOption('mild');
			await asCaretaker.locator('#incident-files').setInputFiles(pngUpload('care-new.png'));
			const created = waitForCreatedIncidentId(asCaretaker, 'create');
			await asCaretaker.getByRole('button', { name: 'Save incident' }).click();
			id = await created;
			await expect(asCaretaker).toHaveURL(new RegExp(`/care/${EIN}/incidents/${id}$`), {
				timeout: 10_000
			});
			await expect(asCaretaker.getByRole('heading', { level: 1, name: title })).toBeVisible();
			// Photos picked while logging go on the overview.
			await expect(asCaretaker.locator('img[alt="care-new.png"]').first()).toBeVisible();

			await asMember.goto(`/${EIN}/health`);
			const open = asMember.getByRole('region', { name: 'Open incidents' });
			await expect(open).toContainText(title);
		} finally {
			if (id) await deleteIncidentViaUi(asMember, EIN, id);
		}
	});

	test('caretaker cannot open a resolved incident', async ({ app, asMember, asCaretaker }) => {
		let id: string | undefined;
		try {
			id = await createIncidentViaUi(asMember, EIN, { title: unique('resolved') });
			// The caretaker has the page open while the member resolves it.
			await asCaretaker.goto(`/care/${EIN}/incidents/${id}`);
			await expect(asCaretaker.getByRole('button', { name: 'Update', exact: true })).toBeVisible();

			await waitForHydration(asMember);
			await asMember.getByRole('button', { name: 'Mark resolved' }).click();
			await asMember.getByRole('dialog').getByRole('button', { name: 'Mark resolved' }).click();
			await expect(asMember.getByTestId('incident-status')).toContainText('Resolved');

			// Their next update POST gets 404, as do media polls and uploads.
			const post = await asCaretaker.request.post(`/care/${EIN}/incidents/${id}?/addUpdate`, {
				headers: { Origin: app.server.baseURL, Accept: 'application/json' },
				form: { body: 'Too late' }
			});
			expect(post.status()).toBe(404);
			const poll = await asCaretaker.request.get(mediaBase(EIN, id));
			expect(poll.status()).toBe(404);
			const upload = await asCaretaker.request.post(mediaBase(EIN, id), {
				headers: { Origin: app.server.baseURL },
				multipart: { file: pngUpload() }
			});
			expect(upload.status()).toBe(404);

			const res = await asCaretaker.goto(`/care/${EIN}/incidents/${id}`);
			expect(res?.status()).toBe(404);
			await asCaretaker.goto(`/care/${EIN}`);
			await expect(banner(asCaretaker)).toHaveCount(0);
		} finally {
			if (id) await deleteIncidentViaUi(asMember, EIN, id);
		}
	});

	test("caretaker gets 403 on an unassigned companion's open incident", async ({
		app,
		asMember,
		asCaretaker
	}) => {
		let id: string | undefined;
		try {
			id = await createIncidentViaUi(asMember, EDWARD, { title: unique('unassigned') });
			const page = await asCaretaker.goto(`/care/${EDWARD}/incidents/${id}`);
			expect(page?.status()).toBe(403);
			const form = await asCaretaker.goto(`/care/${EDWARD}/incidents/new`);
			expect(form?.status()).toBe(403);

			const headers = { Origin: app.server.baseURL, Accept: 'application/json' };
			const update = await asCaretaker.request.post(`/care/${EDWARD}/incidents/${id}?/addUpdate`, {
				headers,
				form: { body: 'Not mine' }
			});
			expect(update.status()).toBe(403);
			const create = await asCaretaker.request.post(`/care/${EDWARD}/incidents/new?/create`, {
				headers,
				form: { title: unique('sneaky') }
			});
			expect(create.status()).toBe(403);
		} finally {
			if (id) await deleteIncidentViaUi(asMember, EDWARD, id);
		}
	});

	test('caretaker incident page shows the linked vet visit title but no documents', async ({
		app,
		asMember,
		asCaretaker
	}) => {
		const docName = `${unique('doc')}.pdf`;
		let id: string | undefined;
		let docId: string | undefined;
		try {
			id = await createIncidentViaUi(asMember, EIN, { title: unique('vet') });
			const linked = await asMember.request.post(`/${EIN}/health/incidents/${id}?/link`, {
				headers: { Origin: app.server.baseURL, Accept: 'application/json' },
				form: { healthEventId: 'seed-health-1' }
			});
			expect(linked.status()).toBe(200);
			const doc = await asMember.request.post(`/api/companions/${EIN}/documents`, {
				headers: { Origin: app.server.baseURL },
				multipart: { file: pdfUpload(docName), healthEventId: id }
			});
			expect(doc.status()).toBe(200);
			docId = (await doc.json()).id;
			const docTitle = docName.replace(/\.pdf$/, '');

			// The member sees the document under Related.
			await asMember.goto(`/${EIN}/health/incidents/${id}`);
			await expect(asMember.getByRole('region', { name: 'Related' })).toContainText(docTitle);

			await asCaretaker.goto(`/care/${EIN}/incidents/${id}`);
			await expect(asCaretaker.getByRole('region', { name: 'Progress' })).toContainText(
				'Wellness checkup'
			);
			await expect(asCaretaker.getByRole('region', { name: 'Related' })).toHaveCount(0);
			await expect(asCaretaker.getByText(docTitle)).toHaveCount(0);
		} finally {
			if (id) await deleteIncidentViaUi(asMember, EIN, id);
			if (docId)
				await asMember.request.delete(`/api/companions/${EIN}/documents/${docId}`, {
					headers: { Origin: app.server.baseURL }
				});
		}
	});
});

test.describe('caretaker medications', () => {
	test('on shift: card shows the medication and Given logs a dose credited to the caretaker', async ({
		app,
		asCaretaker
	}) => {
		// A medication called "Medication schedule" is how an upgraded install's
		// old free text arrives; it has to show on the card like any other.
		const name = 'Medication schedule';
		const id = insertMedication(app.dataDir, {
			companionId: EIN,
			name,
			dose: '1 tablet',
			instructions: 'Heartworm chew on the first of the month.'
		});
		try {
			await asCaretaker.goto(`/care/${EIN}`);
			await waitForHydration(asCaretaker);
			const card = asCaretaker.getByTestId('care-medications');
			await expect(card.getByText(name, { exact: true })).toBeVisible({ timeout: 8_000 });
			await expect(card.getByText('Heartworm chew on the first of the month.')).toBeVisible();
			await expect(card.getByText('1 tablet')).toBeVisible();
			// Read-only here: no link to the owner pages, no edit.
			await expect(card.getByRole('link')).toHaveCount(0);

			await card.getByRole('button', { name: 'Given' }).click();
			await expect(asCaretaker.getByText(`${name} given`).first()).toBeVisible({
				timeout: 8_000
			});
			await expect
				.poll(() => dosesFor(app.dataDir, id))
				.toEqual([{ givenBy: SEED.caretaker.id, source: 'manual' }]);
		} finally {
			deleteMedications(app.dataDir, [id]);
		}
	});

	test('a dose reminder says Done logs a dose, without naming any supply', async ({
		app,
		asCaretaker
	}) => {
		const supplyId = insertCountedSupply(app.dataDir, {
			name: 'e2e-care-supply',
			unit: 'tablet',
			quantity: 9
		});
		const medicationId = insertMedication(app.dataDir, {
			companionId: EIN,
			name: 'e2e-care-dose-med',
			supplyId
		});
		const reminderId = insertDoseReminder(app.dataDir, {
			companionId: EIN,
			medicationId,
			title: 'e2e-care-dose-rem',
			dueAt: new Date(Date.now() + 60 * 60 * 1000)
		});
		try {
			await asCaretaker.goto(`/care/${EIN}`);
			await waitForHydration(asCaretaker);
			await expect(
				asCaretaker.getByRole('button', { name: 'Log a dose of e2e-care-dose-med' }).first()
			).toBeVisible({ timeout: 8_000 });
			await asCaretaker.getByText('e2e-care-dose-rem', { exact: true }).first().click();
			await expect(asCaretaker.getByRole('dialog').getByText('Done logs a dose.')).toBeVisible();
			await expect(asCaretaker.getByText('e2e-care-supply')).toHaveCount(0);
		} finally {
			deleteReminders(app.dataDir, [reminderId]);
			deleteMedications(app.dataDir, [medicationId]);
			deleteSupplies(app.dataDir, [supplyId]);
		}
	});

	test('a failed Given says why instead of staying silent', async ({ app, asCaretaker }) => {
		const id = insertMedication(app.dataDir, { companionId: EIN, name: 'e2e-care-stale' });
		try {
			await asCaretaker.goto(`/care/${EIN}`);
			await waitForHydration(asCaretaker);
			const card = asCaretaker.getByTestId('care-medications');
			await expect(card.getByText('e2e-care-stale')).toBeVisible({ timeout: 8_000 });
			// The course ends while the page is open.
			endMedication(app.dataDir, id);
			await card.getByRole('button', { name: 'Given' }).first().click();
			await expect(asCaretaker.getByText('This medication has ended.')).toBeVisible({
				timeout: 8_000
			});
			expect(dosesFor(app.dataDir, id)).toEqual([]);
		} finally {
			deleteMedications(app.dataDir, [id]);
		}
	});

	test('direct POSTs cannot log a dose for an ended medication or another companion', async ({
		app,
		asCaretaker
	}) => {
		const ended = insertMedication(app.dataDir, {
			companionId: EIN,
			name: 'e2e-care-ended',
			endedOn: '2020-01-01'
		});
		const edwards = insertMedication(app.dataDir, { companionId: EDWARD, name: 'e2e-care-edward' });
		const julias = insertMedication(app.dataDir, { companionId: JULIA, name: 'e2e-care-julia' });
		const post = async (companionId: string, id: string) => {
			const res = await asCaretaker.request.post(`/care/${companionId}?/given`, {
				headers: { Origin: app.server.baseURL, Accept: 'application/json' },
				form: { id }
			});
			return { status: res.status(), body: await res.json() };
		};
		try {
			expect((await post(EIN, ended)).status).toBe(400);
			// Another companion's medication through an assigned companion's URL.
			expect((await post(EIN, julias)).status).toBe(404);
			// An unassigned companion's own URL.
			const unassigned = await post(EDWARD, edwards);
			expect(unassigned.status).toBe(403);
			expect(unassigned.body.type).toBe('failure');
			for (const id of [ended, edwards, julias]) expect(dosesFor(app.dataDir, id)).toEqual([]);
		} finally {
			deleteMedications(app.dataDir, [ended, edwards, julias]);
		}
	});
});

// Off shift needs its own server: the shared one has Faye on shift.
type World = { server: AppServer; dir: string };
const offShift = base.extend<{ world: World }>({
	// eslint-disable-next-line no-empty-pattern
	world: async ({}, use, testInfo) => {
		const dir = path.join(
			REPO_ROOT,
			'.test-data',
			`care-meds-${testInfo.workerIndex}-${testInfo.testId}`
		);
		const dbPath = createSeededDbNoShift(dir);
		let server: AppServer;
		try {
			server = await startAppServer({ dbPath });
		} catch (err) {
			fs.rmSync(dir, { recursive: true, force: true });
			throw err;
		}
		await use({ server, dir });
		await server.stop();
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

offShift(
	'off shift: medications are read-only and a direct POST is refused',
	async ({ world, browser }) => {
		const id = insertMedication(world.dir, { companionId: EIN, name: 'e2e-care-offshift' });
		const ctx = await browser.newContext({ baseURL: world.server.baseURL });
		const page = await ctx.newPage();
		try {
			await page.goto('/auth/login');
			await page.getByLabel('Username').fill(SEED.caretaker.username);
			await page.getByLabel('Password', { exact: true }).fill(SEED.password);
			await page.getByRole('button', { name: 'Sign in' }).click();
			await expect(page.getByLabel('Username')).toHaveCount(0, { timeout: 10_000 });

			await page.goto(`/care/${EIN}`);
			const card = page.getByTestId('care-medications');
			await expect(card.getByText('e2e-care-offshift')).toBeVisible({ timeout: 8_000 });
			await expect(card.getByRole('button', { name: 'Given' })).toHaveCount(0);

			const res = await page.request.post(`/care/${EIN}?/given`, {
				headers: { Origin: world.server.baseURL, Accept: 'application/json' },
				form: { id }
			});
			expect(res.status()).toBe(403);
			expect(dosesFor(world.dir, id)).toEqual([]);
		} finally {
			await ctx.close();
		}
	}
);
