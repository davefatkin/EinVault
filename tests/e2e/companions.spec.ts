import { test, expect } from '../lib/fixtures';
import { todayUTC } from '../lib/dates';
import { deleteCompanionByName } from '../lib/companions';
import { SEED } from '../lib/seed';
import { waitForHydration } from '../lib/hydration';

// Helper: create a companion via the /companions/new form and return its id
// extracted from the redirect URL.
async function createCompanion(
	page: import('@playwright/test').Page,
	name: string
): Promise<string> {
	await page.goto('/companions/new');
	await page.locator('#name').fill(name);
	await page.getByRole('button', { name: 'Add Companion' }).click();
	// Server redirects to /{id} on success
	await expect(page).not.toHaveURL(/\/companions\/new/, { timeout: 10_000 });
	const url = page.url();
	// URL is /{id} — extract the last path segment
	const id = url.split('/').filter(Boolean).pop()!;
	expect(id).toBeTruthy();
	return id;
}

test.describe('companion crud', () => {
	test('member creates a companion', async ({ asMember }) => {
		const id = await createCompanion(asMember, 'e2e-comp-create');
		// Should have landed on the companion dashboard page
		await expect(asMember).toHaveURL(new RegExp(id));
		// The companion name should be visible in the page heading (not a hidden dropdown option)
		await expect(asMember.locator('h1').filter({ hasText: 'e2e-comp-create' })).toBeVisible();
	});

	test('edit persists breed', async ({ asMember }) => {
		const id = await createCompanion(asMember, 'e2e-comp-edit');

		await asMember.goto(`/companions/${id}/edit`);
		await asMember.locator('#breed').fill('e2e-breed');
		await asMember.getByRole('button', { name: 'Save Changes' }).click();

		// After save the page stays on the edit page and shows a success toast
		await expect(asMember.getByText('Changes saved.')).toBeVisible({ timeout: 8_000 });

		// Reload and confirm the value is persisted
		await asMember.goto(`/companions/${id}/edit`);
		await expect(asMember.locator('#breed')).toHaveValue('e2e-breed');
	});

	test('edit form has no medication schedule field (medications have their own page)', async ({
		asMember
	}) => {
		await asMember.goto(`/companions/${SEED.companions.ein.id}/edit`);
		await waitForHydration(asMember);
		await asMember.getByRole('button', { name: 'Caretaker info', exact: true }).click();
		await expect(asMember.locator('#feedingSchedule')).toBeVisible();
		await expect(asMember.locator('[name="medicationSchedule"]')).toHaveCount(0);
		await expect(asMember.getByText('Medication schedule', { exact: true })).toHaveCount(0);
	});

	test('a schedule over the limit is refused and stays in the form', async ({ asMember }) => {
		const id = await createCompanion(asMember, 'e2e-comp-long');
		await asMember.goto(`/companions/${id}/edit`);
		await waitForHydration(asMember);
		await asMember.getByRole('button', { name: 'Caretaker info' }).click();
		const field = asMember.locator('#feedingSchedule');
		await field.fill('x'.repeat(5001));
		await asMember.getByRole('button', { name: 'Save Changes' }).click();

		const error = asMember.getByText('Feeding schedule: Too long (max 5000 characters).');
		await expect(error).toBeInViewport();
		await expect(field).toHaveValue('x'.repeat(5001));

		await field.fill('x'.repeat(5000));
		await asMember.getByRole('button', { name: 'Save Changes' }).click();
		await expect(asMember.getByText('Changes saved.')).toBeVisible();
	});

	test('empty name is rejected', async ({ asMember }) => {
		await asMember.goto('/companions/new');

		// The #name input has HTML `required`; clicking submit without filling it
		// triggers browser validation and never navigates away.
		await asMember.getByRole('button', { name: 'Add Companion' }).click();

		// URL must still be on /companions/new — no redirect to a companion page
		await expect(asMember).toHaveURL(/\/companions\/new/);

		// The name input should be invalid per the browser constraint API
		const nameInput = asMember.locator('#name');
		const validity = await nameInput.evaluate((el) => (el as HTMLInputElement).validity.valid);
		expect(validity).toBe(false);
	});

	test('admin can archive then restore a companion', async ({ asAdmin }) => {
		// Archive action is admin-only (confirmed in +page.server.ts).
		const id = await createCompanion(asAdmin, 'e2e-comp-archive');

		// Navigate to the edit page. The archive card is outside the tab switcher, always visible.
		await asAdmin.goto(`/companions/${id}/edit`);

		// Click the trigger button to reveal the archive panel.
		// Key from i18n: 'page.companion.edit.archiveButton' = 'Archive {name}'
		const triggerBtn = asAdmin.getByRole('button', { name: /Archive e2e-comp-archive/i });
		await triggerBtn.scrollIntoViewIfNeeded();
		await triggerBtn.click();

		// Wait for the archive form to appear in the DOM (it's inside {#if showArchivePanel}).
		const archiveForm = asAdmin.locator('form[action="?/archive"]');
		await expect(archiveForm).toBeVisible({ timeout: 5_000 });

		// The date field is pre-filled; submit immediately.
		await archiveForm.locator('button[type="submit"]').click();

		// Server redirects to /admin/companions after archive
		await expect(asAdmin).toHaveURL(/\/admin\/companions/, { timeout: 10_000 });

		// The "Past Companions" section must be visible on the admin companions page.
		await expect(asAdmin.getByText('Past Companions')).toBeVisible({ timeout: 8_000 });

		// The archived companion entry has a restore form scoped to it.
		// Use the restore form's hidden companionId input to uniquely identify the right form.
		const restoreForm = asAdmin.locator(`form[action*="restore"]:has(input[value="${id}"])`);
		await expect(restoreForm).toBeVisible();

		// Click the restore submit button
		await restoreForm.locator('button[type="submit"]').click();

		// After restore the companion moves from Past Companions back to the active Companions
		// list. The Past Companions section disappears once the list is empty (only one archived
		// companion in this test). Wait for "Past Companions" to leave the page as confirmation
		// that the server re-render completed, then verify the companion is active again.
		await expect(asAdmin.getByText('Past Companions')).toBeHidden({ timeout: 8_000 });

		// Companion should now appear in the active companions list
		await expect(
			asAdmin
				.locator('div')
				.filter({ hasText: /e2e-comp-archive/ })
				.first()
		).toBeVisible();
	});

	test('an evening archive west of UTC keeps the local day', async ({ asAdmin, app, browser }) => {
		const id = await createCompanion(asAdmin, 'e2e-comp-evening');
		const ctx = await browser.newContext({
			baseURL: app.server.baseURL,
			storageState: await app.stateFor('admin', browser),
			timezoneId: 'America/New_York'
		});
		try {
			const page = await ctx.newPage();
			// 22:00 in New York, already June 11 in UTC.
			await page.clock.setFixedTime(new Date('2026-06-11T02:00:00Z'));
			await page.goto(`/companions/${id}/edit`);
			await waitForHydration(page);
			await page.getByRole('button', { name: 'Archive e2e-comp-evening' }).click();
			await expect(page.locator('#archivedAt')).toHaveValue('2026-06-10');
			await page.locator('form[action="?/archive"] button[type="submit"]').click();
			await expect(page).toHaveURL(/\/admin\/companions/, { timeout: 10_000 });
			await expect(page.getByText('6/10/2026')).toBeVisible();
		} finally {
			await ctx.close();
			deleteCompanionByName(app.dataDir, 'e2e-comp-evening');
		}
	});

	test('species picker sets defaults and a cat shows the cat icon', async ({ asAdmin }) => {
		await asAdmin.goto('/companions/new');

		// Other: the breed field becomes "Type" and weight defaults to grams.
		// Retry the pick: a click before hydration doesn't reach the bound state.
		await expect(async () => {
			await asAdmin.getByRole('radio', { name: 'Other', exact: true }).check({ force: true });
			await expect(asAdmin.locator('#weightUnit')).toHaveValue('g', { timeout: 1_000 });
		}).toPass();
		await expect(asAdmin.getByLabel('Type', { exact: true })).toBeVisible();

		// Cat: back to pounds, cat breed placeholder.
		await asAdmin.getByRole('radio', { name: 'Cat', exact: true }).check({ force: true });
		await expect(asAdmin.locator('#weightUnit')).toHaveValue('lbs');
		await expect(asAdmin.getByLabel('Breed', { exact: true })).toHaveAttribute(
			'placeholder',
			'Maine Coon'
		);

		await asAdmin.locator('#name').fill('e2e-comp-cat');
		await asAdmin.getByRole('button', { name: 'Add Companion' }).click();
		await expect(asAdmin).not.toHaveURL(/\/companions\/new/, { timeout: 10_000 });

		await expect(asAdmin.locator('h1').filter({ hasText: 'e2e-comp-cat' })).toBeVisible();
		// Hero subtitle leads with the species icon.
		await expect(asAdmin.locator('p', { hasText: '🐈' }).first()).toBeVisible();
	});

	test('exact and approximate ages, homecoming day, and future dob rejection', async ({
		asAdmin
	}) => {
		// 100 days is never a whole number of months, so this dob can't trigger a celebration
		// banner in other specs sharing the worker DB. Don't change it to a month-aligned count like 90.
		const hundredDaysAgo = new Date(`${todayUTC()}T00:00:00Z`);
		hundredDaysAgo.setUTCDate(hundredDaysAgo.getUTCDate() - 100);
		const dob = hundredDaysAgo.toISOString().slice(0, 10);

		await asAdmin.goto('/companions/new');
		await asAdmin.locator('#name').fill('e2e-comp-age');
		await asAdmin.locator('#dob').fill(dob);
		await asAdmin.getByRole('button', { name: 'Add Companion' }).click();
		await expect(asAdmin).not.toHaveURL(/\/companions\/new/, { timeout: 10_000 });
		const id = asAdmin.url().split('/').filter(Boolean).pop()!;
		const meta = asAdmin.getByTestId('companion-meta');
		await expect(meta).toHaveText(/\b\d+mo \d+d old\b/);

		await asAdmin.goto(`/companions/${id}/edit`);
		await asAdmin.getByLabel('Approximate').check();
		await asAdmin.locator('#homecomingDate').fill(dob);
		await asAdmin.getByRole('button', { name: 'Save Changes' }).click();
		await expect(asAdmin.getByText('Changes saved.')).toBeVisible({ timeout: 8_000 });
		await asAdmin.goto(`/${id}`);
		await expect(meta).toHaveText(/~\d+mo old/);
		await expect(meta).toContainText('Home since');

		// A future dob is rejected server-side (the date input's max is bypassed).
		await asAdmin.goto(`/companions/${id}/edit`);
		await asAdmin.locator('#dob').evaluate((el) => {
			const input = el as HTMLInputElement;
			input.removeAttribute('max');
			input.value = '2999-01-01';
		});
		await asAdmin.getByRole('button', { name: 'Save Changes' }).click();
		await expect(
			asAdmin.getByText('Enter a real birth date that is not in the future.')
		).toBeVisible({ timeout: 8_000 });
	});
});
