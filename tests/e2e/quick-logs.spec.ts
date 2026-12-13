import Database from 'better-sqlite3';
import path from 'node:path';
import { test, expect } from '../lib/fixtures';
import { waitForHydration } from '../lib/hydration';
import { insertDoseReminder, deleteReminders } from '../lib/medications';

const EIN = 'seed-comp-ein';
const EDWARD = 'seed-comp-edward';
const JULIA = 'seed-comp-julia';

test.describe('custom quick logs', () => {
	test('member creates, executes, reorders, disables, and shares a quick log', async ({
		asMember,
		asAdmin
	}) => {
		// Create via settings sub-page, assigned to both companions.
		await asMember.goto('/settings/quick-logs');
		await asMember.getByRole('button', { name: 'Add quick log' }).click();
		await asMember.locator('input[name="name"]').fill('Evening walk');
		await asMember.locator('label').filter({ hasText: /Walk/i }).first().click();
		// Both companions are pre-checked on create; add a note.
		await asMember.locator('textarea[name="items[0].note"]').fill('around the block');
		await asMember.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(asMember.getByText('Evening walk')).toBeVisible();

		// The button shows on the companion detail page and executes with remember.
		await asMember.goto(`/${EIN}`);
		const pill = asMember.getByRole('button', { name: /Evening walk/ });
		await expect(pill).toBeVisible();
		await pill.click();
		// Panel opens with target pills; log it.
		await asMember.getByRole('button', { name: /Log Evening walk/ }).click();
		await expect(asMember.getByText(/Evening walk logged/)).toBeVisible();

		// The event landed with the preset note.
		await asMember.goto(`/${EIN}/log`);
		await expect(asMember.getByText('around the block').first()).toBeVisible();

		// Dashboard also shows the button (2+ companions → no redirect).
		await asMember.goto('/');
		await expect(asMember.getByRole('button', { name: /Evening walk/ })).toBeVisible();

		// Create a second one to exercise reordering.
		await asMember.goto('/settings/quick-logs');
		await asMember.getByRole('button', { name: 'Add quick log' }).click();
		await asMember.locator('input[name="name"]').fill('Breakfast');
		await asMember.locator('label').filter({ hasText: /Meal/i }).first().click();
		await asMember.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(asMember.getByText('Breakfast')).toBeVisible();

		// Move "Breakfast" up so it precedes "Evening walk". Assert relative order
		// by row position (not absolute index) so unrelated quick logs the member
		// may already own don't matter.
		const walkRow = asMember.locator('div.divide-y > div').filter({ hasText: 'Evening walk' });
		const breakfastRow = asMember.locator('div.divide-y > div').filter({ hasText: 'Breakfast' });
		const rowY = async (l: typeof walkRow) => (await l.boundingBox())!.y;
		expect(await rowY(walkRow)).toBeLessThan(await rowY(breakfastRow));
		await breakfastRow.getByRole('button', { name: 'Move up' }).click();
		await expect(async () => {
			expect(await rowY(breakfastRow)).toBeLessThan(await rowY(walkRow));
		}).toPass();

		// Disable "Breakfast"; its button disappears from the dashboard.
		await breakfastRow.getByRole('button', { name: 'Disable' }).click();
		await expect(breakfastRow.getByText('Disabled')).toBeVisible();
		await asMember.goto('/');
		await expect(asMember.getByRole('button', { name: /Breakfast/ })).toHaveCount(0);
		await expect(asMember.getByRole('button', { name: /Evening walk/ })).toBeVisible();

		// Share "Evening walk" with the admin; copy semantics.
		await asMember.goto('/settings/quick-logs');
		await asMember
			.locator('div.divide-y > div')
			.filter({ hasText: 'Evening walk' })
			.getByRole('button', { name: 'Share', exact: true })
			.click();
		await asMember.locator('label').filter({ hasText: 'Spike' }).first().click();
		await asMember.getByRole('button', { name: 'Share copy' }).click();
		await expect(asMember.getByText('Copied to 1 user.')).toBeVisible();

		// Admin sees an independent copy in their own list.
		await asAdmin.goto('/settings/quick-logs');
		await expect(asAdmin.getByText('Evening walk')).toBeVisible();

		// Member renames the original; admin's copy is untouched.
		await asMember
			.locator('div.divide-y > div')
			.filter({ hasText: 'Evening walk' })
			.getByRole('button', { name: 'Edit' })
			.click();
		await asMember.locator('input[name="name"]').fill('Evening walk v2');
		await asMember.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(asMember.getByText('Evening walk v2')).toBeVisible();

		await asAdmin.reload();
		await expect(asAdmin.getByText('Evening walk v2')).toHaveCount(0);
		await expect(asAdmin.getByText('Evening walk')).toBeVisible();
	});

	test('a user with no quick logs sees where to make them', async ({ asAdmin }) => {
		await asAdmin.goto('/');
		await waitForHydration(asAdmin);
		const hint = asAdmin.getByTestId('quick-log-empty-hint');
		await expect(hint).toContainText('Make your own one-tap buttons in');
		await expect(hint.getByRole('link', { name: 'Settings > Quick logs' })).toHaveAttribute(
			'href',
			'/settings/quick-logs'
		);
	});

	test('quick log with a single assigned companion logs in one click', async ({ asMember }) => {
		// Create assigned to Ein only. Uncheck every other preselected companion,
		// not just Edward, since specs sharing this worker's DB may have added more.
		await asMember.goto('/settings/quick-logs');
		await asMember.getByRole('button', { name: 'Add quick log' }).click();
		await asMember.locator('input[name="name"]').fill('Sardine snack');
		await asMember.locator('label').filter({ hasText: /Treat/i }).first().click();
		const preselected = await asMember
			.locator('input[name="companionIds"]:checked')
			.evaluateAll((els) => els.map((el) => (el as HTMLInputElement).value));
		for (const value of preselected) {
			if (value === EIN) continue;
			await asMember.locator(`input[name="companionIds"][value="${value}"]`).click({ force: true });
		}
		await asMember.locator('textarea[name="items[0].note"]').fill('ate one sardine');
		await asMember.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(asMember.getByText('Sardine snack')).toBeVisible();

		// One click on the companion page logs it — no target picker step.
		await asMember.goto(`/${EIN}`);
		// Freeze the browser clock 2 minutes behind the server: the freshly
		// logged event's server timestamp is then "in the future" client-side.
		// The recent-activity widget must not hide it (#179).
		await asMember.clock.setFixedTime(Date.now() - 120_000);
		await asMember.getByRole('button', { name: /Sardine snack/ }).click();
		await expect(asMember.getByText(/Sardine snack logged/)).toBeVisible();
		await expect(asMember.getByRole('button', { name: /Log Sardine snack/ })).toHaveCount(0);

		// Recent activity timeline picks up the entry without a reload.
		await expect(asMember.getByText('ate one sardine').first()).toBeVisible();
	});

	test('a quick log with a custom activity shows its icon and name', async ({ asMember }) => {
		const name = `e2e Sniff ${Date.now().toString(36)}`;
		await asMember.goto('/settings/quick-logs');
		await waitForHydration(asMember);
		await asMember.getByRole('button', { name: 'Add quick log' }).click();
		await asMember.locator('input[name="name"]').fill(name);
		await asMember.locator('label').filter({ hasText: 'Scent work' }).first().click();
		await expect(
			asMember.locator('input[name="items[0].type"][value="custom:ca-scent"]')
		).toBeChecked();
		await asMember.locator('input[name="items[0].durationMinutes"]').fill('20');
		await asMember.getByRole('button', { name: 'Save', exact: true }).click();

		const row = asMember.locator('div.divide-y > div').filter({ hasText: name });
		await expect(row.getByText('Scent work (20 min)')).toBeVisible();
		await expect(row.getByText('👃')).toBeVisible();

		await asMember.goto(`/${EIN}`);
		const button = asMember.getByRole('button', { name: new RegExp(name) });
		await expect(button).toContainText('👃');
		await button.click();
		await asMember.getByRole('button', { name: new RegExp(`Log ${name}`) }).click();
		const toast = asMember.locator('.toast-item').filter({ hasText: `${name} logged` });
		await expect(toast).toContainText('Scent work (20 min)');
	});

	test('caretaker manages quick logs scoped to assigned companions', async ({ asCaretaker }) => {
		await asCaretaker.goto('/care/settings/quick-logs');
		await asCaretaker.getByRole('button', { name: 'Add quick log' }).click();

		// Companion picker only offers the assigned companions (Ein, Julia), not Edward.
		await expect(asCaretaker.locator(`input[name="companionIds"][value="${EIN}"]`)).toHaveCount(1);
		await expect(asCaretaker.locator(`input[name="companionIds"][value="${JULIA}"]`)).toHaveCount(
			1
		);
		await expect(asCaretaker.locator(`input[name="companionIds"][value="${EDWARD}"]`)).toHaveCount(
			0
		);
		// Target Ein only so the button logs in one click.
		await asCaretaker
			.locator(`input[name="companionIds"][value="${JULIA}"]`)
			.click({ force: true });

		await asCaretaker.locator('input[name="name"]').fill('Care walk');
		await asCaretaker.locator('textarea[name="items[0].note"]').fill('around the park');
		await asCaretaker.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(asCaretaker.getByText('Care walk')).toBeVisible();

		// The button renders on the care page (seeded caretaker is on shift). With a
		// single target companion it logs in one click — no target picker step.
		await asCaretaker.goto(`/care/${EIN}`);
		await asCaretaker.getByRole('button', { name: /Care walk/ }).click();
		await expect(asCaretaker.getByText(/Care walk logged/)).toBeVisible();
		await expect(asCaretaker.getByRole('button', { name: /Log Care walk/ })).toHaveCount(0);

		// Today's activity refreshes in place (no reload).
		await expect(asCaretaker.getByText('around the park').first()).toBeVisible();
	});

	test('manager offers household species types and hides companions that cannot take one', async ({
		asMember
	}) => {
		await asMember.goto('/settings/quick-logs');
		// A click that lands before hydration is dropped, so retry until the editor opens.
		const nameInput = asMember.locator('input[name="name"]');
		await expect(async () => {
			if (!(await nameInput.isVisible()))
				await asMember.getByRole('button', { name: 'Add quick log' }).click();
			await expect(nameInput).toBeVisible({ timeout: 1_000 });
		}).toPass();

		// Household has dogs and a cat: the litter box is on offer.
		await expect(asMember.locator('input[name="items[0].type"][value="litter"]')).toHaveCount(1);

		await nameInput.fill('e2e Potty break');
		await asMember.locator('input[name="items[0].type"][value="bathroom"]').click({ force: true });
		// A bathroom log can't target the cat.
		await expect(asMember.locator(`input[name="companionIds"][value="${JULIA}"]`)).toHaveCount(0);
		await expect(asMember.locator(`input[name="companionIds"][value="${EIN}"]`)).toHaveCount(1);
		await asMember.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(asMember.getByText('e2e Potty break')).toBeVisible();

		await asMember.goto(`/${EIN}`);
		await expect(asMember.getByRole('button', { name: /e2e Potty break/ })).toBeVisible();

		await asMember.goto(`/${JULIA}`);
		await expect(
			asMember
				.locator('section', { hasText: 'Quick log' })
				.first()
				.getByRole('link', {
					name: /Litter box/
				})
		).toBeVisible();
		await expect(asMember.getByRole('button', { name: /e2e Potty break/ })).toHaveCount(0);
	});
	test('a morning quick log logs a meal, a walk and a dose, and undo reverts all three', async ({
		asMember,
		app
	}) => {
		const medId = `e2e-ql-med-${Date.now()}`;
		const medName = `Apoquel ${medId.slice(-6)}`;
		const db = () => new Database(path.join(app.dataDir, 'einvault.db'));
		const sqlite = db();
		try {
			sqlite
				.prepare('INSERT INTO medications (id, companion_id, name, started_on) VALUES (?, ?, ?, ?)')
				.run(medId, EIN, medName, '2020-01-01');
		} finally {
			sqlite.close();
		}
		const reminderId = insertDoseReminder(app.dataDir, {
			companionId: EIN,
			medicationId: medId,
			title: `${medName} dose`,
			dueAt: new Date(Date.now() - 60_000)
		});
		const reminderOpen = () => {
			const conn = db();
			try {
				const row = conn
					.prepare('SELECT completed_at AS c FROM reminders WHERE id = ?')
					.get(reminderId) as { c: number | null };
				return row.c === null;
			} finally {
				conn.close();
			}
		};
		const activityCount = () => {
			const conn = db();
			try {
				return (
					conn
						.prepare(
							"SELECT COUNT(*) AS n FROM daily_events WHERE companion_id = ? AND type IN ('meal','walk')"
						)
						.get(EIN) as { n: number }
				).n;
			} finally {
				conn.close();
			}
		};
		const doseCount = () => {
			const conn = db();
			try {
				return (
					conn
						.prepare('SELECT COUNT(*) AS n FROM medication_doses WHERE medication_id = ?')
						.get(medId) as { n: number }
				).n;
			} finally {
				conn.close();
			}
		};
		try {
			await asMember.goto('/settings/quick-logs');
			await waitForHydration(asMember);
			await asMember.getByRole('button', { name: 'Add quick log' }).click();
			await asMember.locator('input[name="name"]').fill('e2e Morning');

			// The only activity can't be removed.
			await expect(asMember.getByRole('button', { name: 'Remove item 1' })).toBeDisabled();

			await asMember.locator('label').filter({ hasText: /Meal/i }).first().click();
			await asMember.getByRole('button', { name: 'Add medication' }).click();
			await asMember.locator('select[name="items[1].medicationId"]').selectOption(medId);
			// Deselecting the medication's companion removes its dose from the editor.
			const einChip = asMember.locator(`input[name="companionIds"][value="${EIN}"]`);
			await einChip.click({ force: true });
			await expect(asMember.locator('select[name="items[1].medicationId"]')).toHaveCount(0);
			await einChip.click({ force: true });
			await asMember.getByRole('button', { name: 'Add medication' }).click();
			await asMember.locator('select[name="items[1].medicationId"]').selectOption(medId);
			await asMember.getByRole('button', { name: 'Add activity' }).click();
			await asMember.locator('input[name="items[2].type"][value="walk"]').click({ force: true });
			await asMember.locator('input[name="items[2].durationMinutes"]').fill('30');

			// One target so the button runs on a single click.
			const preselected = await asMember
				.locator('input[name="companionIds"]:checked')
				.evaluateAll((els) => els.map((el) => (el as HTMLInputElement).value));
			for (const value of preselected) {
				if (value === EIN) continue;
				await asMember
					.locator(`input[name="companionIds"][value="${value}"]`)
					.click({ force: true });
			}
			await asMember.getByRole('button', { name: 'Save', exact: true }).click();
			await expect(asMember.getByText('e2e Morning')).toBeVisible();

			await asMember.goto(`/${EIN}`);
			await waitForHydration(asMember);
			const activitiesBefore = activityCount();
			expect(reminderOpen()).toBe(true);
			await asMember.getByRole('button', { name: /e2e Morning/ }).click();
			const toast = asMember.locator('[data-toast-id]').filter({ hasText: 'e2e Morning logged' });
			await expect(toast).toContainText(`Meal`);
			await expect(toast).toContainText('30 min');
			await expect(toast).toContainText(`${medName} given`);
			expect(doseCount()).toBe(1);
			expect(activityCount()).toBe(activitiesBefore + 2);
			expect(reminderOpen()).toBe(false);

			await toast.getByRole('button', { name: 'Undo' }).click();
			await expect(asMember.getByText('Undone', { exact: true })).toBeVisible();
			await expect.poll(doseCount).toBe(0);
			expect(activityCount()).toBe(activitiesBefore);
			expect(reminderOpen()).toBe(true);
		} finally {
			const conn = db();
			try {
				conn.pragma('foreign_keys = ON');
				conn.prepare('DELETE FROM quick_logs WHERE name = ?').run('e2e Morning');
				conn.prepare('DELETE FROM medications WHERE id = ?').run(medId);
			} finally {
				conn.close();
			}
			deleteReminders(app.dataDir, [reminderId]);
		}
	});
});
