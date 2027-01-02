import type { Page } from '@playwright/test';
import { test, expect } from '../lib/fixtures';
import { pngUpload, pdfUpload } from '../lib/files';
import { todayUTC } from '../lib/dates';
import { waitForHydration } from '../lib/hydration';
import { insertMedication, insertDose, deleteMedications } from '../lib/medications';
import { deleteIncidentViaUi, incidentUrl, waitForCreatedIncidentId } from '../lib/incidents';

const COMP = 'seed-comp-ein';

// The day page preview, not the timeline: the timeline is paginated, so other
// tests' entries can push this one off the first page.
async function previewTable(page: Page, date: string, body: string) {
	await page.goto(`/${COMP}/journal/${date}`);
	await waitForHydration(page);
	await page.locator('textarea').first().fill(body);
	await page.getByRole('button', { name: 'Preview', exact: true }).click();
	return page.locator('.prose table');
}

test.describe('journal day editor', () => {
	test('write entry with autosave', async ({ asMember }) => {
		await asMember.goto(`/${COMP}/journal/2026-05-01`);
		await waitForHydration(asMember);

		const textarea = asMember.locator('textarea');
		await textarea.fill('e2e journal body');

		// Select the Good mood (aria-pressed button with title 'Good')
		const goodBtn = asMember.locator('button[title="Good"]');
		await goodBtn.click();

		// Trigger blur by clicking the page heading
		await asMember.locator('h1').first().click();

		// Wait for the saved-status indicator
		await expect(asMember.getByText('✓ Saved')).toBeVisible({ timeout: 5_000 });

		// Reload and confirm persistence
		await asMember.reload();

		await expect(asMember.locator('textarea')).toHaveValue('e2e journal body');
		// Good mood pill should still be pressed
		await expect(asMember.locator('button[title="Good"][aria-pressed="true"]')).toBeVisible();
	});

	test('autosave reports a signed-out save and retries after sign-in (#318)', async ({
		asMember
	}) => {
		await asMember.goto(`/${COMP}/journal/2026-05-04`);
		await waitForHydration(asMember);

		// Drop the session cookie in this context only; the server session stays
		// valid, so restoring the cookie stands in for signing in again.
		const cookies = await asMember.context().cookies();
		await asMember.context().clearCookies();

		await asMember.locator('textarea').fill('e2e written while signed out');
		await expect(asMember.getByText('Signed out, not saved')).toBeVisible({ timeout: 5_000 });
		await expect(asMember.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
			'href',
			'/auth/login'
		);

		await asMember.context().addCookies(cookies);
		await asMember.evaluate(() => window.dispatchEvent(new Event('focus')));
		await expect(asMember.getByText('✓ Saved')).toBeVisible({ timeout: 5_000 });

		await asMember.reload();
		await expect(asMember.locator('textarea')).toHaveValue('e2e written while signed out');
	});

	test('typing then changing the day right away keeps the text on its own day', async ({
		asMember
	}) => {
		const text = `e2e nav ${Date.now().toString(36)}`;
		await asMember.goto(`/${COMP}/journal/2026-05-06`);
		await waitForHydration(asMember);
		await asMember.locator('textarea').first().fill(text);
		// Well inside the 800 ms debounce.
		await asMember.getByRole('link', { name: 'Previous day' }).click();
		await expect(asMember).toHaveURL(new RegExp(`/${COMP}/journal/2026-05-05$`));
		await expect(asMember.locator('textarea').first()).not.toHaveValue(text);

		await asMember.goto(`/${COMP}/journal/2026-05-06`);
		await expect(asMember.locator('textarea').first()).toHaveValue(text);
	});

	test('a failed save holds navigation and asks before leaving', async ({ asMember }) => {
		const text = `e2e unsaved ${Date.now().toString(36)}`;
		await asMember.goto(`/${COMP}/journal/2026-05-07`);
		await waitForHydration(asMember);
		await asMember.route(/\?\/save$/, (route) => route.abort());
		await asMember.locator('textarea').first().fill(text);
		await expect(asMember.getByText('Save failed')).toBeVisible({ timeout: 5_000 });

		await asMember.getByRole('link', { name: 'Previous day' }).click();
		const dialog = asMember.getByRole('dialog');
		await expect(
			dialog.getByText("Your journal text isn't saved.", { exact: false })
		).toBeVisible();
		await dialog.getByRole('button', { name: 'Cancel' }).click();
		await expect(asMember).toHaveURL(new RegExp(`/${COMP}/journal/2026-05-07$`));
		await expect(asMember.locator('textarea').first()).toHaveValue(text);

		await asMember.getByRole('link', { name: 'Previous day' }).click();
		await asMember.getByRole('dialog').getByRole('button', { name: 'Leave' }).click();
		await expect(asMember).toHaveURL(new RegExp(`/${COMP}/journal/2026-05-06$`));
		await asMember.unroute(/\?\/save$/);
	});

	test('photo upload', async ({ asMember }) => {
		await asMember.goto(`/${COMP}/journal/2026-05-02`);
		await waitForHydration(asMember);

		// Write a short body so an entry row exists (upload needs entry id in some impls)
		const textarea = asMember.locator('textarea');
		await textarea.fill('e2e photo test');
		await asMember.locator('h1').first().click();
		await expect(asMember.getByText('✓ Saved')).toBeVisible({ timeout: 5_000 });

		// The file input is visually hidden inside the label; setInputFiles works on hidden inputs
		const fileInput = asMember.locator('input[type="file"][name="photos"]').first();
		await fileInput.setInputFiles(pngUpload());

		// Wait for a photo thumbnail to appear
		await expect(asMember.locator('img[src*="/api/photos/journal/"]').first()).toBeVisible({
			timeout: 15_000
		});

		// Reload and confirm the photo is still there
		await asMember.reload();
		await expect(asMember.locator('img[src*="/api/photos/journal/"]').first()).toBeVisible({
			timeout: 10_000
		});
	});

	test('caption edit and photo delete', async ({ asMember }) => {
		// Start from the 2026-05-02 page where the photo was uploaded in the prior test.
		// Each test gets its own worker-scoped seeded DB — the photo was uploaded in the
		// same worker above, so it persists. But because Playwright can run tests in any
		// order within a describe, we ensure the photo exists first.
		await asMember.goto(`/${COMP}/journal/2026-05-02`);
		await waitForHydration(asMember);

		// Make sure a photo is present; if not, upload one.
		const mediaImg = asMember.locator('img[src*="/api/photos/journal/"]').first();
		const count = await mediaImg.count();
		if (count === 0) {
			const textarea = asMember.locator('textarea');
			await textarea.fill('e2e caption test');
			await asMember.locator('h1').first().click();
			await expect(asMember.getByText('✓ Saved')).toBeVisible({ timeout: 5_000 });

			const fileInput = asMember.locator('input[type="file"][name="photos"]').first();
			await fileInput.setInputFiles(pngUpload());
			await expect(mediaImg).toBeVisible({ timeout: 15_000 });
		}

		// Click "Edit Caption"
		const editCaptionBtn = asMember.getByRole('button', { name: 'Edit Caption' }).first();
		await editCaptionBtn.click();

		// Fill in the caption textarea
		const captionInput = asMember.locator('textarea[name="photo-notes"]').first();
		await captionInput.fill('e2e-caption');

		// Save
		await asMember.getByRole('button', { name: 'Save' }).first().click();

		// Caption text should now appear
		await expect(asMember.getByText('e2e-caption')).toBeVisible({ timeout: 5_000 });

		// Reload and confirm caption persisted
		await asMember.reload();
		await expect(asMember.getByText('e2e-caption')).toBeVisible({ timeout: 5_000 });

		// Delete the photo
		// Hover the photo thumbnail to reveal the delete button
		const mediaContainer = asMember
			.locator('div.group')
			.filter({ has: asMember.locator('img[src*="/api/photos/journal/"]') })
			.first();
		await mediaContainer.hover();

		const deleteBtn = mediaContainer.getByRole('button', { name: 'Delete media' });
		await deleteBtn.click();

		// Confirm in the dialog (scope to the confirm dialog to avoid the aria-labeled trash button)
		const confirmDialog = asMember.locator('[role="dialog"]');
		await confirmDialog.getByRole('button', { name: 'Delete' }).click();

		// Photo should be gone
		await expect(asMember.locator('img[src*="/api/photos/journal/"]')).toHaveCount(0, {
			timeout: 5_000
		});

		// Reload and confirm still gone
		await asMember.reload();
		await expect(asMember.locator('img[src*="/api/photos/journal/"]')).toHaveCount(0, {
			timeout: 5_000
		});
	});

	test('journal timeline marks today and opens media in the lightbox', async ({ asMember }) => {
		const today = (() => {
			const n = new Date();
			const p = (x: number) => String(x).padStart(2, '0');
			return `${n.getUTCFullYear()}-${p(n.getUTCMonth() + 1)}-${p(n.getUTCDate())}`;
		})();

		// Create today's entry with a photo.
		await asMember.goto(`/${COMP}/journal/${today}`);
		await waitForHydration(asMember);
		await asMember.locator('textarea').first().fill('timeline e2e body');
		await asMember.locator('h1').first().click();
		await expect(asMember.getByText('✓ Saved')).toBeVisible({ timeout: 8_000 });
		const fileInput = asMember.locator('input[type="file"][name="photos"]').first();
		await fileInput.setInputFiles(pngUpload());
		await expect(asMember.locator('img[src*="/api/photos/journal/"]').first()).toBeVisible({
			timeout: 15_000
		});

		// On the list, today's row shows the "Today" marker and the thumbnail opens the lightbox.
		await asMember.goto(`/${COMP}/journal`);
		await expect(asMember.getByText('Today', { exact: true }).first()).toBeVisible({
			timeout: 8_000
		});
		await asMember.locator('img[src*="/api/photos/journal/"]').first().click();
		await expect(asMember.locator('[role="dialog"]')).toBeVisible({ timeout: 5_000 });
	});

	test('timeline shows a day that has activities but no journal entry (#181)', async ({
		asMember
	}) => {
		// Edward's newest seeded journal entry is days old and no spec writes one
		// for today, so today is an activity-only day on his timeline.
		await asMember.goto('/seed-comp-edward/log?type=grooming');
		await waitForHydration(asMember);
		await asMember.getByRole('button', { name: '30 min', exact: true }).click();
		await asMember.getByRole('button', { name: /^Log / }).click();
		await expect(asMember.getByText(/Activity logged/)).toBeVisible();

		await asMember.goto('/seed-comp-edward/journal');
		await expect(asMember.getByText('Today', { exact: true }).first()).toBeVisible({
			timeout: 8_000
		});
		// The chip spells out minutes: a bare "m" reads as meters (#518).
		await expect(
			asMember.getByRole('button', { name: /grooming\s*·\s*30 min/i }).first()
		).toBeVisible();
	});

	test('journal list shows entries', async ({ asMember }) => {
		await asMember.goto(`/${COMP}/journal`);

		// The seed entry body is rendered as markdown HTML; the raw text will appear
		// inside the prose container
		await expect(asMember.getByText('Clean bill of health')).toBeVisible({ timeout: 8_000 });
	});

	test('edit shows the editor alongside the original author', async ({ asMember, asAdmin }) => {
		const date = '2026-05-20';

		// Member authors the entry.
		await asMember.goto(`/${COMP}/journal/${date}`);
		await waitForHydration(asMember);
		await asMember.locator('textarea').first().fill('authored by member');
		await asMember.locator('h1').first().click();
		await expect(asMember.getByText('✓ Saved')).toBeVisible({ timeout: 8_000 });

		// Admin edits the same entry.
		await asAdmin.goto(`/${COMP}/journal/${date}`);
		await waitForHydration(asAdmin);
		await asAdmin.locator('textarea').first().fill('edited by admin');
		await asAdmin.locator('h1').first().click();
		await expect(asAdmin.getByText('✓ Saved')).toBeVisible({ timeout: 8_000 });

		// List shows both attributions on that entry's card.
		await asMember.goto(`/${COMP}/journal`);
		// Scope to the card containing the edited body text (each entry is a rounded-2xl border card).
		const card = asMember
			.locator('div.rounded-2xl.border.bg-card')
			.filter({ hasText: 'edited by admin' });
		await expect(card.getByText(/by Jet/)).toBeVisible({ timeout: 8_000 });
		await expect(card.getByText(/edited by Spike/)).toBeVisible({ timeout: 8_000 });

		// The day editor page shows the same attribution in its header.
		await asMember.goto(`/${COMP}/journal/${date}`);
		await expect(asMember.getByText(/edited by Spike/).first()).toBeVisible({
			timeout: 8_000
		});
	});

	test('two doses of one medication show as one chip and both times on the day page', async ({
		asMember,
		app
	}) => {
		const name = `e2e-journal-dose-${Date.now().toString(36)}`;
		const medId = insertMedication(app.dataDir, { companionId: COMP, name, dose: '5 mg' });
		try {
			const today = todayUTC();
			insertDose(app.dataDir, medId, new Date(`${today}T08:00:00Z`));
			insertDose(app.dataDir, medId, new Date(`${today}T20:00:00Z`));

			await asMember.goto(`/${COMP}/journal`);
			await waitForHydration(asMember);
			const chip = asMember.getByRole('link', { name: new RegExp(`^${name} ×2`) });
			await expect(chip).toHaveCount(1);
			await expect(chip).toBeVisible();
			await expect(chip).toHaveAttribute('href', `/${COMP}/medications/${medId}`);

			await asMember
				.getByTestId('journal-day')
				.filter({ has: chip })
				.getByRole('link', { name: 'Edit' })
				.click();
			const row = asMember
				.getByTestId('day-health-records')
				.getByRole('link', { name: new RegExp(name) });
			await expect(row).toHaveCount(1);
			await expect(row).toContainText('5 mg');
			await expect(row).toContainText(/Jet,\s\S/);
			await expect(row.locator('time')).toHaveCount(2);

			await row.click();
			await expect(asMember).toHaveURL(new RegExp(`/${COMP}/medications/${medId}$`));
		} finally {
			deleteMedications(app.dataDir, [medId]);
		}
	});

	test('timeline and day page show the day’s health records (#291)', async ({ asMember }) => {
		const stamp = Date.now().toString(36);
		const eventTitle = `e2e-dayitem-event-${stamp}`;
		const docName = `e2e-dayitem-${stamp}.pdf`;
		const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

		// A health event dated today (server-local), a weight and a document.
		await asMember.goto(`/${COMP}/health`);
		await waitForHydration(asMember);
		await asMember.getByRole('button', { name: 'Add Event' }).click();
		await asMember.locator('#title').fill(eventTitle);
		// datetime-local; noon keeps the server-UTC day for any browser offset under 12h
		await asMember.locator('#occurredAt').fill(`${todayUTC()}T12:00`);
		await asMember.locator('select[name="type"]').selectOption('vet_visit');
		await asMember.getByRole('button', { name: 'Save Event' }).click();
		await expect(asMember.getByText(eventTitle)).toBeVisible({ timeout: 8_000 });

		await asMember.getByRole('button', { name: 'Log Weight' }).click();
		await asMember.locator('#weight').fill('27.4');
		await asMember.getByRole('button', { name: 'Log Weight' }).last().click();
		await expect(
			asMember
				.locator('section')
				.filter({ hasText: 'Weight History' })
				.getByText(/27\.4\b/)
		).toBeVisible({ timeout: 8_000 });

		await asMember.goto(`/${COMP}/documents`);
		await waitForHydration(asMember);
		await asMember.locator('input[type="file"]').setInputFiles(pdfUpload(docName));
		await expect(asMember.getByText(docName)).toBeVisible({ timeout: 15_000 });

		// Timeline chips. Located by unique text, never by day number or count.
		await asMember.goto(`/${COMP}/journal`);
		await waitForHydration(asMember);
		const healthChip = asMember.getByRole('button', { name: new RegExp(`^${esc(eventTitle)}`) });
		const weightChip = asMember.getByRole('button', { name: /^27\.4 / });
		const docChip = asMember.getByRole('button', { name: new RegExp(`^${esc(docName)}`) });
		await expect(healthChip).toBeVisible();
		await expect(weightChip).toBeVisible();
		await expect(docChip).toBeVisible();

		// The document chip previews in place.
		await docChip.click();
		await expect(asMember.getByRole('dialog', { name: docName })).toBeVisible({ timeout: 8_000 });
		await asMember.keyboard.press('Escape');
		await expect(asMember.getByRole('dialog', { name: docName })).toHaveCount(0);

		// The health chip opens the detail in place; its link opens the Health page.
		await healthChip.click();
		const detail = asMember.getByRole('dialog', { name: eventTitle });
		await expect(detail).toBeVisible({ timeout: 8_000 });
		await expect(asMember).toHaveURL(new RegExp(`/${COMP}/journal$`));
		await asMember.keyboard.press('Escape');
		await expect(detail).toHaveCount(0);

		await weightChip.click();
		await expect(asMember.getByRole('dialog').getByText(/27\.4/)).toBeVisible();
		await asMember.keyboard.press('Escape');

		await healthChip.click();
		await asMember.getByRole('link', { name: 'Open in Health' }).click();
		await expect(asMember).toHaveURL(new RegExp(`/${COMP}/health`));
		await expect(asMember.locator('[role="dialog"]').getByText(eventTitle)).toBeVisible({
			timeout: 8_000
		});
		await asMember.goBack();
		await expect(asMember).toHaveURL(new RegExp(`/${COMP}/journal$`));
		await expect(healthChip).toBeVisible();

		// The day page lists the event under "Health records".
		await asMember
			.getByTestId('journal-day')
			.filter({ has: healthChip })
			.getByRole('link', { name: 'Edit' })
			.click();
		const section = asMember.getByTestId('day-health-records');
		await expect(section.getByText('Health records')).toBeVisible({ timeout: 8_000 });
		await expect(section.getByText(eventTitle)).toBeVisible();
		await section.getByRole('button', { name: new RegExp(`^${esc(eventTitle)}`) }).click();
		await expect(asMember.getByRole('dialog', { name: eventTitle })).toBeVisible();
	});

	test('Back from a health record keeps days loaded with Load more', async ({ asMember }) => {
		// Ein's seed spans 19 timeline days, under the page size of 20. Three
		// old health events push the timeline onto a second page.
		const stamp = Date.now().toString(36);
		await asMember.goto(`/${COMP}/health`);
		await waitForHydration(asMember);
		for (const daysAgo of [400, 401, 402]) {
			const d = new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);
			const title = `e2e-old-${stamp}-${daysAgo}`;
			await asMember.getByRole('button', { name: 'Add Event' }).click();
			await asMember.locator('#title').fill(title);
			await asMember.locator('#occurredAt').fill(`${d}T12:00`);
			await asMember.getByRole('button', { name: 'Save Event' }).click();
			await expect(asMember.getByText(title)).toBeVisible({ timeout: 8_000 });
		}

		await asMember.goto(`/${COMP}/journal`);
		await waitForHydration(asMember);
		const days = asMember.getByTestId('journal-day');
		const firstPage = await days.count();

		// Load pages until the oldest health chip is rendered.
		const oldChip = asMember.getByRole('button', { name: new RegExp(`^e2e-old-${stamp}-402`) });
		let prev = firstPage;
		for (let i = 0; i < 5 && !(await oldChip.isVisible()); i++) {
			await asMember.getByRole('button', { name: 'Load older entries' }).click();
			await expect.poll(() => days.count()).toBeGreaterThan(prev);
			prev = await days.count();
		}
		await expect(oldChip).toBeVisible();
		const loaded = await days.count();

		await oldChip.click();
		await asMember.getByRole('link', { name: 'Open in Health' }).click();
		await expect(asMember.locator('[role="dialog"]')).toBeVisible({ timeout: 8_000 });
		await asMember.goBack();
		await expect(asMember).toHaveURL(new RegExp(`/${COMP}/journal$`));
		await expect(days).toHaveCount(loaded);
		await expect(oldChip).toBeInViewport();
	});

	test('an empty day shows the health records empty state and the add menu', async ({
		asMember
	}) => {
		const empty = new Date(Date.now() - 3000 * 86_400_000).toISOString().slice(0, 10);
		await asMember.goto(`/${COMP}/journal/${empty}`);
		await waitForHydration(asMember);
		const section = asMember.getByTestId('day-health-records');
		const emptyState = section.getByText('No health records for this day.');
		await expect(emptyState).toBeVisible();
		await expect(
			section.getByText(
				'Health events, weights, medication doses and documents dated this day show here.'
			)
		).toBeVisible();

		await section.getByRole('button', { name: 'Add', exact: true }).click();
		await asMember.getByRole('menuitem', { name: 'Link health event' }).click();
		await expect(section.locator('form[action="?/linkHealth"]')).toBeVisible();
		await expect(emptyState).toBeHidden();
		await section.getByRole('button', { name: 'Cancel' }).click();
		await expect(section.locator('form[action="?/linkHealth"]')).toHaveCount(0);
		await expect(emptyState).toBeVisible();

		// The add form says its event stays linked to this day.
		await section.getByRole('button', { name: 'Add', exact: true }).click();
		await asMember.getByRole('menuitem', { name: 'Health event', exact: true }).click();
		await expect(
			asMember
				.getByRole('dialog')
				.getByText('Events you add here stay linked to this day, even with another date.')
		).toBeVisible();
	});

	test('the add menu works from the keyboard', async ({ asMember }) => {
		await asMember.goto(`/${COMP}/journal/2026-05-13`);
		await waitForHydration(asMember);
		const trigger = asMember
			.getByTestId('day-health-records')
			.getByRole('button', { name: 'Add', exact: true });
		await trigger.focus();
		await asMember.keyboard.press('Enter');
		await expect(
			asMember.getByRole('menuitem', { name: 'Health event', exact: true })
		).toBeFocused();
		await asMember.keyboard.press('ArrowDown');
		await expect(asMember.getByRole('menuitem', { name: 'Weight' })).toBeFocused();
		await asMember.keyboard.press('End');
		await expect(asMember.getByRole('menuitem', { name: 'Link health event' })).toBeFocused();
		await asMember.keyboard.press('Home');
		await expect(
			asMember.getByRole('menuitem', { name: 'Health event', exact: true })
		).toBeFocused();
		await asMember.keyboard.press('Escape');
		await expect(asMember.getByRole('menu')).toHaveCount(0);
		await expect(trigger).toBeFocused();
	});

	test('links an older health event from a day and unlinks it (#291)', async ({ asMember }) => {
		const stamp = Date.now().toString(36);
		const title = `e2e-link-${stamp}`;
		const old = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);

		// An older health event this test owns.
		await asMember.goto(`/${COMP}/health`);
		await waitForHydration(asMember);
		await asMember.getByRole('button', { name: 'Add Event' }).click();
		await asMember.locator('#title').fill(title);
		await asMember.locator('#occurredAt').fill(`${old}T12:00`);
		await asMember.getByRole('button', { name: 'Save Event' }).click();
		await expect(asMember.getByText(title)).toBeVisible({ timeout: 8_000 });

		// Type, then link right away: the text must survive the link's refresh.
		await asMember.goto(`/${COMP}/journal/${todayUTC()}`);
		await waitForHydration(asMember);
		const note = `e2e link note ${stamp}`;
		await asMember.locator('textarea').first().fill(note);
		await asMember
			.getByTestId('day-health-records')
			.getByRole('button', { name: 'Add', exact: true })
			.click();
		await asMember.getByRole('menuitem', { name: 'Link health event' }).click();
		const select = asMember.locator('#link-health-event');
		const value = await select.locator('option', { hasText: title }).getAttribute('value');
		await select.selectOption(value!);
		await asMember.getByRole('button', { name: 'Link', exact: true }).click();

		const section = asMember.getByTestId('day-health-records');
		const row = section.locator('[data-linked="true"]').filter({ hasText: title });
		await expect(row).toBeVisible({ timeout: 8_000 });
		await asMember.reload();
		await expect(asMember.locator('textarea').first()).toHaveValue(note);

		// Timeline: the chip is marked as linked.
		await asMember.goto(`/${COMP}/journal`);
		await waitForHydration(asMember);
		const chip = asMember.locator('button[data-linked="true"]').filter({ hasText: title });
		await expect(chip).toBeVisible();

		// The health page modal lists the linking day.
		await asMember.goto(`/${COMP}/health`);
		await asMember.getByText(title).first().click();
		await expect(
			asMember.getByTestId('health-detail-journal').locator(`a[href$="/journal/${todayUTC()}"]`)
		).toBeVisible({ timeout: 8_000 });
		await asMember.keyboard.press('Escape');

		// Unlink from the day page.
		await asMember.goto(`/${COMP}/journal/${todayUTC()}`);
		await waitForHydration(asMember);
		await asMember
			.getByTestId('day-health-records')
			.locator('[data-linked="true"]')
			.filter({ hasText: title })
			.click();
		await asMember.getByRole('button', { name: 'Unlink from this day' }).click();
		await expect(
			asMember
				.getByTestId('day-health-records')
				.locator('[data-linked="true"]')
				.filter({ hasText: title })
		).toHaveCount(0);
		await asMember.goto(`/${COMP}/journal`);
		await expect(
			asMember.locator('button[data-linked="true"]').filter({ hasText: title })
		).toHaveCount(0);
	});

	test('switching companion on the same date does not carry the entry text over', async ({
		asMember
	}) => {
		const text = `e2e switch ${Date.now().toString(36)}`;
		await asMember.goto(`/${COMP}/journal/${todayUTC()}`);
		await waitForHydration(asMember);
		await asMember.locator('textarea').first().fill(text);
		await asMember.locator('h1').first().click();
		await expect(asMember.getByText('✓ Saved')).toBeVisible({ timeout: 5_000 });

		await asMember.getByRole('button', { name: 'Switch companion' }).click();
		await asMember
			.getByRole('group', { name: 'Switch companion' })
			.getByRole('link', { name: 'Edward' })
			.first()
			.click();
		await expect(asMember).toHaveURL(/\/seed-comp-edward\/journal\//);
		await expect(asMember.locator('textarea').first()).not.toHaveValue(text);
	});

	async function openAdd(page: import('@playwright/test').Page, item: string) {
		await page
			.getByTestId('day-health-records')
			.getByRole('button', { name: 'Add', exact: true })
			.click();
		await page.getByRole('menuitem', { name: item, exact: true }).click();
	}

	test('logs a vet visit with a new file and an existing document from the day page', async ({
		asMember
	}) => {
		const stamp = Date.now().toString(36);
		const existing = `e2e-existing-${stamp}.pdf`;
		const fresh = `e2e-new-${stamp}.pdf`;
		const title = `e2e-visit-${stamp}`;

		// An unattached document this test owns.
		await asMember.goto(`/${COMP}/documents`);
		await waitForHydration(asMember);
		await asMember.locator('input[type="file"]').setInputFiles(pdfUpload(existing));
		await expect(asMember.getByText(existing)).toBeVisible({ timeout: 8_000 });

		await asMember.goto(`/${COMP}/journal/2026-05-09`);
		await waitForHydration(asMember);
		await openAdd(asMember, 'Health event');
		const dialog = asMember.getByRole('dialog', { name: 'New Health Event' });
		await dialog.locator('#title').fill(title);
		await dialog.locator('#type').selectOption('vet_visit');
		await dialog.getByTestId('attach-files').setInputFiles(pdfUpload(fresh));
		await dialog.getByRole('checkbox', { name: new RegExp(existing) }).check();
		await dialog.getByRole('button', { name: 'Save Event' }).click();
		await expect(dialog).toHaveCount(0, { timeout: 10_000 });

		const row = asMember.getByTestId('day-health-records').getByRole('button', {
			name: new RegExp(`^${title}`)
		});
		await expect(row).toContainText('2 attached documents');
		await row.click();
		const detail = asMember.getByRole('dialog', { name: title });
		await expect(detail.getByText(existing)).toBeVisible();
		await expect(detail.getByText(fresh)).toBeVisible();
	});

	test('day health event uploads take the chosen category', async ({ asMember }) => {
		const stamp = Date.now().toString(36);
		const file = `e2e-cat-${stamp}.pdf`;
		await asMember.goto(`/${COMP}/journal/2026-05-15`);
		await waitForHydration(asMember);
		await openAdd(asMember, 'Health event');
		const dialog = asMember.getByRole('dialog', { name: 'New Health Event' });
		await dialog.locator('#title').fill(`e2e-cat-${stamp}`);
		await expect(dialog.locator('#day-attach-category')).toHaveCount(0);
		await dialog.getByTestId('attach-files').setInputFiles(pdfUpload(file));
		await dialog.locator('#day-attach-category').selectOption({ label: 'Medical' });
		await dialog.getByRole('button', { name: 'Save Event' }).click();
		await expect(dialog).toHaveCount(0, { timeout: 10_000 });

		await asMember.goto(`/${COMP}/documents`);
		await waitForHydration(asMember);
		await expect(asMember.getByText(file)).toBeVisible({ timeout: 8_000 });
		await expect(
			asMember.locator('li, tr, article').filter({ hasText: file }).first()
		).toContainText('Medical');
	});

	test('a failed attachment keeps the event and names the file', async ({ asMember }) => {
		const stamp = Date.now().toString(36);
		const title = `e2e-partial-${stamp}`;
		await asMember.goto(`/${COMP}/journal/2026-05-14`);
		await waitForHydration(asMember);
		await openAdd(asMember, 'Health event');
		const dialog = asMember.getByRole('dialog', { name: 'New Health Event' });
		await dialog.locator('#title').fill(title);
		await dialog
			.getByTestId('attach-files')
			.setInputFiles([
				pdfUpload(`e2e-ok-${stamp}.pdf`),
				{ name: `e2e-bad-${stamp}.txt`, mimeType: 'text/plain', buffer: Buffer.from('hello') }
			]);
		await dialog.getByRole('button', { name: 'Save Event' }).click();
		await expect(dialog.getByText(`e2e-bad-${stamp}.txt`)).toBeVisible({ timeout: 10_000 });
		await expect(dialog.getByRole('button', { name: 'Save Event' })).toHaveCount(0);
		// The X is also named "Close" but has no text.
		await dialog
			.getByRole('button', { name: 'Close', exact: true })
			.filter({ hasText: 'Close' })
			.click();
		await expect(
			asMember
				.getByTestId('day-health-records')
				.getByRole('button', { name: new RegExp(`^${title}`) })
		).toBeVisible();
	});

	test('an event dated another day is linked to the day it was added from', async ({
		asMember
	}) => {
		const title = `e2e-elsewhere-${Date.now().toString(36)}`;
		await asMember.goto(`/${COMP}/journal/2026-05-10`);
		await waitForHydration(asMember);
		await openAdd(asMember, 'Health event');
		const dialog = asMember.getByRole('dialog', { name: 'New Health Event' });
		await dialog.locator('#title').fill(title);
		await dialog.locator('#occurredAt').fill('2026-05-02T09:00');
		await dialog.getByRole('button', { name: 'Save Event' }).click();
		await expect(
			asMember
				.getByTestId('day-health-records')
				.locator('[data-linked="true"]')
				.filter({ hasText: title })
		).toBeVisible({ timeout: 10_000 });
	});

	test('logging a weight right after typing keeps the journal text', async ({ asMember }) => {
		const text = `e2e weight note ${Date.now().toString(36)}`;
		await asMember.goto(`/${COMP}/journal/2026-05-08`);
		await waitForHydration(asMember);
		await asMember.locator('textarea').first().fill(text);
		await openAdd(asMember, 'Weight');
		const dialog = asMember.getByRole('dialog', { name: 'Log Weight' });
		await dialog.locator('#weight').fill('12.3');
		await dialog.getByRole('button', { name: 'Log Weight' }).click();
		await expect(dialog).toHaveCount(0, { timeout: 10_000 });
		await expect(asMember.getByTestId('day-health-records').getByText('12.3')).toBeVisible();
		await asMember.reload();
		await expect(asMember.locator('textarea').first()).toHaveValue(text);
	});

	test('Back closes an open add modal instead of carrying it to the other day', async ({
		asMember
	}) => {
		await asMember.goto(`/${COMP}/journal/2026-05-16`);
		await waitForHydration(asMember);
		await asMember.getByRole('link', { name: 'Previous day' }).click();
		await expect(asMember).toHaveURL(new RegExp(`/${COMP}/journal/2026-05-15$`));
		await openAdd(asMember, 'Health event');
		const dialog = asMember.getByRole('dialog', { name: 'New Health Event' });
		await expect(dialog).toBeVisible();
		await asMember.goBack();
		await expect(asMember).toHaveURL(new RegExp(`/${COMP}/journal/2026-05-16$`));
		await expect(dialog).toHaveCount(0);
	});

	test('Back closes an open Log activity form (#363)', async ({ asMember }) => {
		await asMember.goto(`/${COMP}/journal/2026-05-21`);
		await waitForHydration(asMember);
		await asMember.getByRole('link', { name: 'Previous day' }).click();
		await expect(asMember).toHaveURL(new RegExp(`/${COMP}/journal/2026-05-20$`));
		await asMember.getByRole('button', { name: 'Log activity' }).click();
		await expect(asMember.locator('#act-notes')).toBeVisible();
		await asMember.goBack();
		await expect(asMember).toHaveURL(new RegExp(`/${COMP}/journal/2026-05-21$`));
		await expect(asMember.locator('#act-notes')).toHaveCount(0);
	});

	test('switching companion closes an open Log activity form (#363)', async ({ asMember }) => {
		await asMember.goto(`/${COMP}/journal/2026-05-22`);
		await waitForHydration(asMember);
		await asMember.getByRole('button', { name: 'Log activity' }).click();
		await asMember.locator('#act-notes').fill(`e2e switch note ${Date.now().toString(36)}`);

		await asMember.getByRole('button', { name: 'Switch companion' }).click();
		await asMember
			.getByRole('group', { name: 'Switch companion' })
			.getByRole('link', { name: 'Edward' })
			.first()
			.click();
		await expect(asMember).toHaveURL(/\/seed-comp-edward\/journal\/2026-05-22$/);
		await expect(asMember.locator('#act-notes')).toHaveCount(0);
	});

	async function uploadPhoto(page: import('@playwright/test').Page) {
		await page.locator('textarea').first().fill('e2e photo day');
		await page.locator('h1').first().click();
		await expect(page.getByText('✓ Saved')).toBeVisible({ timeout: 5_000 });
		await page.locator('input[type="file"][name="photos"]').first().setInputFiles(pngUpload());
	}

	test('Back closes an open media delete confirm (#363)', async ({ asMember }) => {
		await asMember.goto(`/${COMP}/journal/2026-05-28`);
		await waitForHydration(asMember);
		await asMember.getByRole('link', { name: 'Previous day' }).click();
		await expect(asMember).toHaveURL(new RegExp(`/${COMP}/journal/2026-05-27$`));
		await uploadPhoto(asMember);
		const photo = asMember
			.locator('div.group')
			.filter({ has: asMember.locator('img[src*="/api/photos/journal/"]') })
			.first();
		await expect(photo).toBeVisible({ timeout: 15_000 });
		await photo.hover();
		await photo.getByRole('button', { name: 'Delete media' }).click();
		await expect(asMember.getByRole('dialog')).toBeVisible();

		await asMember.goBack();
		await expect(asMember).toHaveURL(new RegExp(`/${COMP}/journal/2026-05-28$`));
		await expect(asMember.getByRole('dialog')).toHaveCount(0);
	});

	test('a photo upload that finishes after Back stays off the new day (#363)', async ({
		asMember
	}) => {
		await asMember.goto(`/${COMP}/journal/2026-05-30`);
		await waitForHydration(asMember);
		await asMember.getByRole('link', { name: 'Previous day' }).click();
		await expect(asMember).toHaveURL(new RegExp(`/${COMP}/journal/2026-05-29$`));

		let release!: () => void;
		const held = new Promise<void>((resolve) => (release = resolve));
		const upload = /\/journal\/2026-05-29\/photos$/;
		await asMember.route(upload, async (route) => {
			if (route.request().method() === 'POST') await held;
			await route.continue();
		});
		await uploadPhoto(asMember);
		await asMember.goBack();
		await expect(asMember).toHaveURL(new RegExp(`/${COMP}/journal/2026-05-30$`));

		const response = asMember.waitForResponse(
			(r) => upload.test(r.url()) && r.request().method() === 'POST'
		);
		release();
		await response;
		// Leave the late upload time to (wrongly) add itself to this day's list.
		await asMember.waitForTimeout(800);
		await expect(asMember.locator('img[src*="/api/photos/journal/"]')).toHaveCount(0);
		await asMember.unroute(upload);

		// It still saved to the day it was added on.
		await asMember.goto(`/${COMP}/journal/2026-05-29`);
		await expect(asMember.locator('img[src*="/api/photos/journal/"]').first()).toBeVisible({
			timeout: 10_000
		});
	});

	test('a health event save that finishes after Back leaves the new day alone (#363)', async ({
		asMember
	}) => {
		const title = `e2e-late-save-${Date.now().toString(36)}`;
		await asMember.goto(`/${COMP}/journal/2026-05-24`);
		await waitForHydration(asMember);
		await asMember.getByRole('link', { name: 'Previous day' }).click();
		await expect(asMember).toHaveURL(new RegExp(`/${COMP}/journal/2026-05-23$`));

		// Hold the save until the user is on the other day.
		let release!: () => void;
		const held = new Promise<void>((resolve) => (release = resolve));
		const action = /\/journal\/2026-05-23\?\/addHealth$/;
		await asMember.route(action, async (route) => {
			await held;
			await route.continue();
		});

		await openAdd(asMember, 'Health event');
		await asMember.getByRole('dialog', { name: 'New Health Event' }).locator('#title').fill(title);
		await asMember.getByRole('button', { name: 'Save Event' }).click();
		await asMember.goBack();
		await expect(asMember).toHaveURL(new RegExp(`/${COMP}/journal/2026-05-24$`));

		await openAdd(asMember, 'Health event');
		const dialog = asMember.getByRole('dialog', { name: 'New Health Event' });
		await expect(dialog).toBeVisible();
		// The late save refreshes the page data as its last step before closing.
		const refreshed = asMember.waitForResponse(/\/journal\/2026-05-24\/__data\.json/);
		release();
		await refreshed;
		// Then it would close the modal; leave it time to (wrongly) do so.
		await asMember.waitForTimeout(800);
		await expect(dialog).toBeVisible();
		await asMember.unroute(action);

		// The event still saved to the day it was added from.
		await asMember.goto(`/${COMP}/journal/2026-05-23`);
		await expect(asMember.getByTestId('day-health-records').getByText(title)).toBeVisible();
	});

	test('browser Back right after typing keeps the text on its own day', async ({ asMember }) => {
		const text = `e2e back ${Date.now().toString(36)}`;
		await asMember.goto(`/${COMP}/journal/2026-05-18`);
		await waitForHydration(asMember);
		await asMember.getByRole('link', { name: 'Previous day' }).click();
		await expect(asMember).toHaveURL(new RegExp(`/${COMP}/journal/2026-05-17$`));
		await asMember.locator('textarea').first().fill(text);
		// Well inside the 800 ms debounce.
		await asMember.goBack();
		await expect(asMember).toHaveURL(new RegExp(`/${COMP}/journal/2026-05-18$`));
		await expect(asMember.locator('textarea').first()).not.toHaveValue(text);

		await asMember.goto(`/${COMP}/journal/2026-05-17`);
		await expect(asMember.locator('textarea').first()).toHaveValue(text);
	});

	test('Save & Add Reminder from the day page opens a prefilled reminder', async ({ asMember }) => {
		const title = `e2e-day-reminder-${Date.now().toString(36)}`;
		await asMember.goto(`/${COMP}/journal/2026-05-19`);
		await waitForHydration(asMember);
		await openAdd(asMember, 'Health event');
		const dialog = asMember.getByRole('dialog', { name: 'New Health Event' });
		await dialog.locator('#title').fill(title);
		// The reminders page strips ?new=1 right after reading it, so wait from before the click.
		const toReminders = asMember.waitForURL(
			(url) =>
				url.pathname === `/${COMP}/reminders` &&
				url.searchParams.get('new') === '1' &&
				url.searchParams.get('title') === title
		);
		await dialog.getByRole('button', { name: 'Save & Add Reminder' }).click();
		await toReminders;
		await expect(asMember.locator('#title')).toHaveValue(title, { timeout: 8_000 });
	});

	test('uploads a document from the day page', async ({ asMember }) => {
		const name = `e2e-day-doc-${Date.now().toString(36)}.pdf`;
		await asMember.goto(`/${COMP}/journal/2026-05-11`);
		await waitForHydration(asMember);
		const chooser = asMember.waitForEvent('filechooser');
		await openAdd(asMember, 'Upload document');
		await (await chooser).setFiles(pdfUpload(name));
		await expect(asMember.getByTestId('day-health-records').getByText(name)).toBeVisible({
			timeout: 10_000
		});
	});

	test('add an incident from the journal day and see its chip', async ({ asMember }) => {
		const title = `e2e-day-incident-${Date.now().toString(36)}`;
		await asMember.goto(`/${COMP}/journal/2026-05-12`);
		await waitForHydration(asMember);
		let id: string | null = null;
		try {
			await openAdd(asMember, 'Incident');
			const dialog = asMember.getByRole('dialog', { name: 'New incident' });
			await expect(
				dialog.getByText('Events you add here stay linked to this day, even with another date.')
			).toBeVisible();
			await dialog.locator('#incident-title').fill(title);
			await dialog.locator('#incident-severity').selectOption('mild');
			// The default start is this day at the browser's time of day, which on
			// some host clocks is another server-UTC day; the incident is then only
			// linked here and its chip opens the detail modal. Noon keeps the day
			// for any browser offset under 12h.
			await dialog.locator('#incident-start').fill('2026-05-12T12:00');
			const created = waitForCreatedIncidentId(asMember, 'addIncident');
			await dialog.getByRole('button', { name: 'Save incident' }).click();
			id = await created;
			await expect(dialog).toHaveCount(0, { timeout: 10_000 });

			// The chip goes straight to the incident page, no detail modal.
			const chip = asMember.getByTestId('day-health-records').getByRole('button', {
				name: new RegExp(`^${title}`)
			});
			await expect(chip).toBeVisible();
			await chip.click();
			await expect(asMember).toHaveURL(incidentUrl(COMP, id), { timeout: 10_000 });
			await expect(asMember.getByRole('heading', { level: 1, name: title })).toBeVisible();
		} finally {
			if (id) await deleteIncidentViaUi(asMember, COMP, id);
		}
	});

	test('a wide markdown table scrolls on screen and prints in full @mobile', async ({
		asMember
	}) => {
		const word = 'Supercalifragilisticexpialidoc';
		const row = (cell: string) => `| ${Array(6).fill(cell).join(' | ')} |`;
		const body = [row(word), row('---'), row(word)].join('\n');
		const table = await previewTable(asMember, '2026-05-25', body);
		await expect(table.locator('th').first()).toBeVisible();
		// Being wider than its box is not enough: clipped columns must be reachable.
		await expect(table).toHaveCSS('overflow-x', 'auto');
		const scrolled = await table.evaluate((el) => {
			el.scrollLeft = 10_000;
			return el.scrollLeft;
		});
		expect(scrolled).toBeGreaterThan(0);

		// Paper cannot scroll, so the table has to lay out as a table again.
		await asMember.emulateMedia({ media: 'print' });
		await expect(table).toHaveCSS('display', 'table');
		await expect(table).toHaveCSS('overflow-x', 'visible');
	});

	test('a printed table keeps times and doses whole and wraps long links @mobile', async ({
		asMember
	}) => {
		// No hyphens and longer than the column, so only the link rule can wrap it.
		const url = `https://example.com/${'medicationleaflet'.repeat(9)}`;
		const instructions = `Give with a full meal and plenty of water. Do not crush the tablet. Watch for drowsiness or an upset stomach for an hour, and call the vet if either lasts into the evening. Full leaflet: ${url}`;
		const body = `| Time | Dose | Instructions |\n| --- | --- | --- |\n| 07:00 | 12.5 mg | ${instructions} |`;
		const table = await previewTable(asMember, '2026-05-26', body);
		await expect(table.locator('td').first()).toBeVisible();
		// Paper width: a desktop window is wide enough to hide any squeezing.
		await asMember.setViewportSize({ width: 794, height: 1123 });
		await asMember.emulateMedia({ media: 'print' });
		await expect(table).toHaveCSS('display', 'table');

		const lines = (word: string) =>
			table.evaluate((el, word) => {
				const cell = [...el.querySelectorAll('td')].find((td) => td.textContent?.includes(word))!;
				const text = cell.firstChild!;
				const start = text.textContent!.indexOf(word);
				const range = document.createRange();
				range.setStart(text, start);
				range.setEnd(text, start + word.length);
				return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
			}, word);
		expect(await lines('07:00')).toBe(1);
		expect(await lines('12.5')).toBe(1);
		const overflow = await table.evaluate((el) => {
			const box = el.parentElement!;
			const { paddingLeft, paddingRight } = getComputedStyle(box);
			return (
				el.scrollWidth - (box.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight))
			);
		});
		expect(overflow).toBeLessThanOrEqual(0);
	});
});
