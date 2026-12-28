import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../lib/fixtures';
import { waitForHydration } from '../lib/hydration';

const EIN = 'seed-comp-ein';
const EDWARD = 'seed-comp-edward';

/** The journal day of a seeded Ein activity, found by its note (never by date). */
async function dayOfNote(page: Page, note: string): Promise<string> {
	const res = await page.request.get(
		`/api/search?q=${encodeURIComponent(note)}&type=daily&companion=${EIN}`
	);
	expect(res.ok()).toBe(true);
	const { results } = (await res.json()) as { results: { href: string }[] };
	expect(results.length).toBeGreaterThan(0);
	return results[0].href;
}

/** A row in the journal day's activity list, by its note text. */
const dayRow = (page: Page, note: string) =>
	page.locator('div.divide-y > div').filter({ hasText: note }).first();

test.describe('custom activities in activity forms', () => {
	test('companion log form picks a custom activity, shows How to and its duration', async ({
		asMember
	}) => {
		const note = `e2e-scent-${Date.now().toString(36)}`;
		await asMember.goto(`/${EIN}/log`);
		await waitForHydration(asMember);
		const form = asMember.locator('form', { has: asMember.locator('textarea[name="notes"]') });

		await form.locator('label').filter({ hasText: 'Scent work' }).click();
		await expect(form.locator('input[name="type"][value="custom:ca-scent"]')).toBeChecked();

		// "How to" starts closed and expands the rendered instructions.
		const guide = form.getByRole('link', { name: 'this beginner guide' });
		await expect(guide).toBeHidden();
		await form.getByText('How to', { exact: true }).click();
		await expect(guide).toBeVisible();
		await expect(guide).toHaveAttribute('href', 'https://example.com/scent-work');

		await form.locator('input[name="durationMinutes"]').fill('35');
		await form.locator('textarea[name="notes"]').fill(note);
		await form.getByRole('button', { name: /^Log 👃 Scent work/ }).click();
		await expect(asMember.getByText(/Activity logged/)).toBeVisible();

		const row = asMember.locator('div.border-b').filter({ hasText: note });
		await expect(row.getByText('Scent work')).toBeVisible();
		await expect(row.getByText('👃')).toBeVisible();
		await expect(row.getByText('35 min')).toBeVisible();

		// The detail modal shows the instructions of an active activity.
		await row.getByRole('button').first().click();
		const dialog = asMember.getByRole('dialog');
		await expect(dialog.getByText('How to', { exact: true })).toBeVisible();
		await expect(dialog.getByRole('link', { name: 'this beginner guide' })).toBeVisible();
		await dialog.getByRole('button', { name: 'Close', exact: true }).click();

		// An untimed custom activity has no duration field.
		await form.locator('label').filter({ hasText: 'Tooth brushing' }).click();
		await expect(form.locator('input[name="type"][value="custom:ca-brush"]')).toBeChecked();
		await expect(form.locator('input[name="durationMinutes"]')).toHaveCount(0);
	});

	test('the log form prefills a listed custom activity only', async ({ asMember }) => {
		await asMember.goto(`/${EIN}/log?type=custom:ca-scent`);
		await expect(asMember.locator('input[name="type"][value="custom:ca-scent"]')).toBeChecked();
		await asMember.goto(`/${EIN}/log?type=custom:ca-agility`);
		await expect(asMember.locator('input[name="type"][value="walk"]')).toBeChecked();
	});

	test('dashboard quick log logs a custom activity for two companions', async ({ asMember }) => {
		const note = `e2e-dash-scent-${Date.now().toString(36)}`;
		await asMember.goto('/');
		await waitForHydration(asMember);
		await asMember.getByText('Quick log', { exact: true }).click();
		const form = asMember.locator('form', { has: asMember.locator('textarea[name="notes"]') });

		await form.locator('label').filter({ hasText: 'Scent work' }).click();
		await expect(form.locator('input[name="type"][value="custom:ca-scent"]')).toBeChecked();
		for (const id of [EIN, EDWARD]) {
			await form.locator(`input[name="companionIds"][value="${id}"]`).click({ force: true });
		}
		await form.locator('textarea[name="notes"]').fill(note);
		await form.getByRole('button', { name: /^Log / }).click();
		await expect(asMember.getByText(/Activity logged/)).toBeVisible();

		for (const id of [EIN, EDWARD]) {
			await asMember.goto(`/${id}/log`);
			const row = asMember.locator('div.border-b').filter({ hasText: note });
			await expect(row.getByText('Scent work')).toBeVisible();
		}
	});

	test('journal edit of an archived activity keeps it and its duration', async ({ asMember }) => {
		await asMember.goto(await dayOfNote(asMember, 'agility-history'));
		await waitForHydration(asMember);
		const row = dayRow(asMember, 'agility-history');
		await expect(row.getByText('Agility drills')).toBeVisible();

		// The detail modal of an archived activity shows no instructions.
		await row.getByRole('button').first().click();
		const dialog = asMember.getByRole('dialog');
		await expect(dialog.getByText('Agility drills').first()).toBeVisible();
		await expect(dialog.getByText('How to', { exact: true })).toHaveCount(0);
		await dialog.getByRole('button', { name: 'Close', exact: true }).click();

		await row.getByRole('button', { name: 'Edit' }).click();
		const edit = asMember.locator('form[action="?/updateActivity"]');
		await expect(edit.locator('input[name="type"][value="custom:ca-agility"]')).toBeChecked();
		await expect(edit.locator('label').filter({ hasText: 'Agility drills' })).toBeVisible();
		const duration = await edit.locator('input[name="durationMinutes"]').inputValue();
		expect(Number(duration)).toBeGreaterThan(0);
		await edit.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(edit).toHaveCount(0);

		await expect(row.getByText('Agility drills')).toBeVisible();
		await expect(row.getByText(`${duration} min`)).toBeVisible();
	});

	test('journal edit of an untimed activity keeps the stored duration', async ({ asMember }) => {
		const note = `before-switch ${Date.now().toString(36)}`;
		await asMember.goto(await dayOfNote(asMember, 'before-switch'));
		await waitForHydration(asMember);
		const row = dayRow(asMember, 'before-switch');
		await expect(row.getByText('Tooth brushing')).toBeVisible();
		await expect(row.getByText('10 min')).toBeVisible();

		await row.getByRole('button', { name: 'Edit' }).click();
		const edit = asMember.locator('form[action="?/updateActivity"]');
		await expect(edit.locator('input[name="type"][value="custom:ca-brush"]')).toBeChecked();
		await expect(edit.locator('input[name="durationMinutes"]')).toHaveValue('10');
		await edit.locator('textarea[name="notes"]').fill(note);
		await edit.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(edit).toHaveCount(0);

		const saved = dayRow(asMember, note);
		await expect(saved.getByText('Tooth brushing')).toBeVisible();
		await expect(saved.getByText('10 min')).toBeVisible();
	});
});

test.describe('custom activities management page', () => {
	const uniq = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);

	async function create(page: Page, name: string, icon = '', instructions = '') {
		const form = page.locator('form[action="?/create"]');
		await form.locator('input[name="name"]').fill(name);
		if (icon) await pickIcon(form, icon);
		if (instructions) await form.locator('textarea[name="instructions"]').fill(instructions);
		await form.getByRole('button', { name: 'Add activity' }).click();
	}
	const row = (page: Page, name: string) => page.locator(`[data-activity="${name}"]`);
	const iconChoice = (form: Locator, icon: string) =>
		form
			.locator('label')
			.filter({ has: form.page().locator(`input[type="radio"][value="${icon}"]`) });
	// A suggested icon is one tap; anything else goes in the Other box.
	async function pickIcon(form: Locator, icon: string) {
		if ((await iconChoice(form, icon).count()) > 0) await iconChoice(form, icon).click();
		else await form.getByLabel('Other emoji').fill(icon);
	}

	test('the emoji picker keys follow the platform', async ({ asMember }) => {
		const hint = asMember.locator('form[action="?/create"]').getByText('Emoji picker:');
		const keys = () => hint.locator('kbd');

		await asMember.addInitScript(() =>
			Object.defineProperty(navigator, 'platform', { get: () => 'Win32' })
		);
		await asMember.goto('/settings/activities');
		await waitForHydration(asMember);
		await expect(keys()).toHaveText(['Win', '.']);
		await expect(asMember.getByLabel('Other emoji').first()).toHaveAccessibleDescription(
			/Emoji picker/
		);
	});

	test('the emoji picker keys show the Mac shortcut', async ({ asMember }) => {
		await asMember.addInitScript(() =>
			Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' })
		);
		await asMember.goto('/settings/activities');
		await waitForHydration(asMember);
		const hint = asMember.locator('form[action="?/create"]').getByText('Emoji picker:');
		await expect(hint.locator('kbd')).toHaveText(['⌃Control', '⌘Command', 'Space']);
	});

	test('no emoji picker keys where there is no standard shortcut', async ({ asMember }) => {
		await asMember.addInitScript(() =>
			Object.defineProperty(navigator, 'platform', { get: () => 'Linux x86_64' })
		);
		await asMember.goto('/settings/activities');
		await waitForHydration(asMember);
		await expect(asMember.getByLabel('Other emoji').first()).toBeVisible();
		await expect(asMember.getByText('Emoji picker:')).toHaveCount(0);
	});

	test('icon picker: a suggestion, any other emoji, then none', async ({ asMember }) => {
		const name = `Fetch ${uniq()}`;
		await asMember.goto('/settings/activities');
		await waitForHydration(asMember);
		const createForm = asMember.locator('form[action="?/create"]');
		// Nothing is picked until the user picks.
		await expect(createForm.locator('input[name="icon"]')).toHaveValue('');
		await expect(createForm.locator('input[type="radio"][value=""]')).toBeChecked();
		await iconChoice(createForm, '🎾').click();
		await expect(createForm.locator('input[name="icon"]')).toHaveValue('🎾');
		await create(asMember, name);
		await expect(row(asMember, name).getByText('🎾')).toBeVisible();
		// The create form starts over after a save.
		await expect(createForm.locator('input[type="radio"][value=""]')).toBeChecked();

		const edit = asMember.locator('form[action="?/update"]');
		await row(asMember, name).getByRole('button', { name: 'Edit' }).click();
		await expect(edit.locator('input[type="radio"][value="🎾"]')).toBeChecked();
		await expect(edit.getByLabel('Other emoji')).toHaveValue('');
		await edit.getByLabel('Other emoji').fill('🐽');
		await expect(edit.locator('input[type="radio"][value="🎾"]')).not.toBeChecked();
		await edit.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(row(asMember, name).getByText('🐽')).toBeVisible();

		await row(asMember, name).getByRole('button', { name: 'Edit' }).click();
		await expect(edit.getByLabel('Other emoji')).toHaveValue('🐽');
		await iconChoice(edit, '').click();
		await expect(edit.getByLabel('Other emoji')).toHaveValue('');
		await edit.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(row(asMember, name).getByRole('button', { name: 'Edit' })).toBeVisible();
		await expect(row(asMember, name).getByText('🐽')).toHaveCount(0);
	});

	test('create, edit, archive and unarchive', async ({ asMember }) => {
		const name = `Nose games ${uniq()}`;
		await asMember.goto('/settings/activities');
		await waitForHydration(asMember);
		await create(asMember, name, '🐽', 'Hide treats and let them sniff.');
		await expect(row(asMember, name)).toBeVisible();
		await expect(row(asMember, name).getByText('Not logged yet')).toBeVisible();

		// Appears as a pill on the companion log page.
		await asMember.goto(`/${EIN}/log`);
		await expect(asMember.locator('label').filter({ hasText: name })).toBeVisible();

		await asMember.goto('/settings/activities');
		await waitForHydration(asMember);
		await row(asMember, name).getByRole('button', { name: 'Edit' }).click();
		const renamed = `${name} renamed`;
		const edit = asMember.locator('form[action="?/update"]');
		await edit.locator('input[name="name"]').fill(renamed);
		await edit.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(row(asMember, renamed)).toBeVisible();
		await expect(row(asMember, name)).toHaveCount(0);

		await row(asMember, renamed).getByRole('button', { name: 'Archive' }).click();
		await expect(row(asMember, renamed).getByRole('button', { name: 'Edit' })).toHaveCount(0);
		await asMember.getByText(/^Archived \(/).click();
		await expect(row(asMember, renamed)).toBeVisible();
		await asMember.goto(`/${EIN}/log`);
		await expect(asMember.locator('label').filter({ hasText: renamed })).toHaveCount(0);

		await asMember.goto('/settings/activities');
		await waitForHydration(asMember);
		await asMember.getByText(/^Archived \(/).click();
		await row(asMember, renamed).getByRole('button', { name: 'Unarchive' }).click();
		await expect(row(asMember, renamed).getByRole('button', { name: 'Edit' })).toBeVisible();
	});

	test('duplicate names are rejected on create and unarchive', async ({ asMember }) => {
		const name = `Nose games ${uniq()}`;
		await asMember.goto('/settings/activities');
		await waitForHydration(asMember);
		await create(asMember, name);
		await expect(row(asMember, name)).toBeVisible();

		await create(asMember, name.toUpperCase());
		await expect(
			asMember.getByText('An active activity with that name already exists.')
		).toBeVisible();

		// Archive, recreate under the same name, then unarchive into the collision.
		await row(asMember, name).getByRole('button', { name: 'Archive' }).click();
		await expect(row(asMember, name).getByRole('button', { name: 'Edit' })).toHaveCount(0);
		await create(asMember, name);
		await expect(row(asMember, name).getByRole('button', { name: 'Edit' })).toBeVisible();
		await asMember.getByText(/^Archived \(/).click();
		await asMember
			.locator(`details [data-activity="${name}"]`)
			.getByRole('button', { name: 'Unarchive' })
			.click();
		await expect(
			asMember.getByText('An active activity with that name already exists.')
		).toBeVisible();
	});

	test('a used activity shows its running total', async ({ asMember }) => {
		await asMember.goto('/settings/activities');
		const scent = row(asMember, 'Scent work');
		await expect(scent).toBeVisible();
		await expect(scent.getByText(/\d+ sessions?/)).toBeVisible();
		await expect(scent.getByText(/\d+h|\d+ min/)).toBeVisible();
		await expect(scent).not.toContainText(/\d+m\b/);
		await expect(scent.getByText('Not logged yet')).toHaveCount(0);
	});

	test('a caretaker cannot read the page data', async ({ asCaretaker }) => {
		const res = await asCaretaker.request.get(
			'/settings/activities/__data.json?x-sveltekit-invalidated=001',
			{ maxRedirects: 0 }
		);
		expect(await res.text()).not.toContain('managedActivities');
		// Kit answers a data request's redirect as a 200 with a redirect payload.
		expect(await res.text()).toContain('/care');
	});
});

test.describe('activity time card', () => {
	test('range and hidden activities persist across reloads', async ({ asMember }) => {
		const card = asMember.getByTestId('activity-time');
		// Named by the activity (and its total); aria-pressed means shown.
		const legendEntry = (name: string) =>
			card.getByRole('button', { name: new RegExp(`^${name} \\d`) });
		const saved = (action: string) =>
			asMember.waitForResponse((r) => r.url().includes(action) && r.request().method() === 'POST');
		const saveRange = async (label: string) => {
			const done = saved('setActivityTimeWeeks');
			await card.getByRole('button', { name: label, exact: true }).click();
			await done;
		};
		const toggle = async (name: string) => {
			const done = saved('setActivityTimeHidden');
			await legendEntry(name).click();
			await done;
		};

		await asMember.goto(`/${EIN}`);
		await waitForHydration(asMember);
		try {
			await expect(card.getByText('Activity time')).toBeVisible();
			await expect(card.getByRole('button', { name: '4w', exact: true })).toHaveAttribute(
				'aria-pressed',
				'true'
			);
			await expect(legendEntry('Scent work')).toHaveAttribute('aria-pressed', 'true');
			// The archived activity's time is older than four weeks.
			await expect(legendEntry('Agility drills')).toHaveCount(0);

			await saveRange('12w');
			await expect(legendEntry('Agility drills')).toBeVisible();
			await toggle('Scent work');
			await expect(legendEntry('Scent work')).toHaveAttribute('aria-pressed', 'false');

			await asMember.reload();
			await waitForHydration(asMember);
			await expect(card.getByRole('button', { name: '12w', exact: true })).toHaveAttribute(
				'aria-pressed',
				'true'
			);
			await expect(legendEntry('Scent work')).toHaveAttribute('aria-pressed', 'false');
			await expect(card.getByRole('img', { name: /Scent work/ })).toHaveCount(0);

			await toggle('Scent work');
			await expect(legendEntry('Scent work')).toHaveAttribute('aria-pressed', 'true');
			await expect(card.getByRole('img', { name: /Scent work/ }).first()).toBeAttached();

			await asMember.reload();
			await expect(legendEntry('Scent work')).toHaveAttribute('aria-pressed', 'true');
		} finally {
			// Shared asMember user: always restore the defaults for later tests.
			try {
				await asMember.goto(`/${EIN}`);
				await waitForHydration(asMember);
				if ((await legendEntry('Scent work').getAttribute('aria-pressed')) === 'false') {
					await toggle('Scent work');
				}
			} finally {
				await saveRange('4w');
			}
		}
	});

	test('all time lists totals and keeps hidden rows', async ({ asMember }) => {
		const card = asMember.getByTestId('activity-time');
		const totals = asMember.getByRole('list', { name: 'All-time totals' });
		const row = (name: RegExp | string) => totals.getByRole('listitem').filter({ hasText: name });
		const toggleButton = (name: RegExp | string) => row(name).getByRole('button');
		const saved = (action: string) =>
			asMember.waitForResponse((r) => r.url().includes(action) && r.request().method() === 'POST');
		const saveRange = async (label: string) => {
			const done = saved('setActivityTimeWeeks');
			await card.getByRole('button', { name: label, exact: true }).click();
			await done;
		};
		const toggle = async (name: RegExp | string) => {
			const done = saved('setActivityTimeHidden');
			await toggleButton(name).click();
			await done;
		};
		const allButton = card.getByRole('button', { name: 'All', exact: true });

		await asMember.goto(`/${EIN}`);
		await waitForHydration(asMember);
		try {
			await saveRange('All');
			await expect(allButton).toHaveAttribute('aria-pressed', 'true');

			await expect(row(/Scent work/)).toContainText(/\d+ sessions?/);
			await expect(row('Tooth brushing')).toContainText(/\d+ min/);
			await expect(row(/Meal/)).toHaveCount(0);

			// Visible rows sort by minutes, so Scent work starts off the bottom.
			await expect(totals.getByRole('listitem').last()).not.toContainText('Scent work');
			await toggle(/Scent work/);
			await expect(toggleButton(/Scent work/)).toHaveAttribute('aria-pressed', 'false');
			await expect(totals.getByRole('listitem').last()).toContainText('Scent work');

			await asMember.reload();
			await waitForHydration(asMember);
			await expect(allButton).toHaveAttribute('aria-pressed', 'true');
			await expect(toggleButton(/Scent work/)).toHaveAttribute('aria-pressed', 'false');
			await expect(totals.getByRole('listitem').last()).toContainText('Scent work');
		} finally {
			// Shared asMember user: restore the defaults for later tests.
			try {
				await asMember.goto(`/${EIN}`);
				await waitForHydration(asMember);
				const onAll = (await allButton.getAttribute('aria-pressed')) === 'true';
				const hidden =
					onAll && (await toggleButton(/Scent work/).getAttribute('aria-pressed')) === 'false';
				if (hidden) await toggle(/Scent work/);
			} finally {
				await saveRange('4w');
			}
		}
	});
});
