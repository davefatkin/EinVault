import { test, expect } from '../lib/fixtures';
import { waitForHydration } from '../lib/hydration';
import { enableAndGetUrl } from '../lib/calendar';
import {
	insertMedication,
	insertCountedSupply,
	insertDoseReminder,
	deleteMedications,
	deleteSupplies,
	deleteReminders,
	dosesFor,
	supplyQuantity
} from '../lib/medications';

const COMP = 'seed-comp-ein';
const BASE = `/${COMP}/reminders`;

/**
 * Fill and submit the "Add Reminder" form.
 * `dueAt` must be a valid datetime-local string, e.g. "2099-01-15T10:00".
 * `recurring` is optional; when provided the recurring checkbox is checked and
 * the interval/unit fields are set.
 */
async function addReminder(
	page: import('@playwright/test').Page,
	opts: {
		title: string;
		type?: string;
		dueAt: string;
		recurring?: { interval: number; unit: 'day' | 'week' | 'month' | 'year' };
		leads?: string[];
	}
) {
	await page.getByRole('button', { name: 'Add Reminder' }).click();
	await page.locator('#title').fill(opts.title);
	if (opts.type) {
		await page.locator('select[name="type"]').selectOption(opts.type);
	}
	// The datetime-local input is rendered by SvelteKit's use:localDatetimes action
	// which converts a UTC ISO to local on load. For a fresh (empty) input we can
	// type directly.
	await page.locator('#dueAt').fill(opts.dueAt);

	if (opts.recurring) {
		const { interval, unit } = opts.recurring;
		// The checkbox uses id="{idPrefix}-isRecurring" where idPrefix="add"
		await page.locator('#add-isRecurring').check();
		await page.locator('#add-recurrenceInterval').fill(String(interval));
		await page.locator('select[name="recurrenceUnit"]').selectOption(unit);
	}

	for (const lead of opts.leads ?? []) {
		await page.getByRole('button', { name: lead, exact: true }).click();
	}

	await page.getByRole('button', { name: 'Save Reminder' }).click();
	// Form closes on success — wait for the button to disappear
	await expect(page.getByRole('button', { name: 'Save Reminder' })).toHaveCount(0, {
		timeout: 8_000
	});
}

/** Tomorrow in "YYYY-MM-DDT10:00" (local) — safe for "future" due dates. */
function tomorrow(): string {
	const d = new Date();
	d.setDate(d.getDate() + 1);
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T10:00`;
}

/** One minute ago in "YYYY-MM-DDT..." — ensures the reminder is already overdue/actionable. */
function justPast(): string {
	const d = new Date(Date.now() - 60_000);
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// Locate the active-reminders section (cards listed before the completed
// <details> element). We use the container div that holds the active cards.
// The Svelte template renders either an empty-state Card or a `div.space-y-3`
// with one Card per active reminder. We scope lookups to the whole page and
// rely on the title text being unique per test (enforced by UNIQUE names).
function activeSection(page: import('@playwright/test').Page) {
	// Active reminders live in one container per urgency group, each marked
	// data-active-group. Completed rows (in <details>) and the detail modal's
	// inner lists are never marked, so this excludes them unambiguously.
	return page.locator('[data-active-group]');
}

function completedSection(page: import('@playwright/test').Page) {
	// The completed reminders are inside a <details> element.
	return page.locator('details');
}

test.describe('reminders', () => {
	test('create one-time reminder appears in active section', async ({ asMember }) => {
		await asMember.goto(BASE);

		await addReminder(asMember, {
			title: 'e2e-rem-once',
			type: 'other',
			dueAt: tomorrow()
		});

		// The new reminder should appear in the active list
		await expect(activeSection(asMember).getByText('e2e-rem-once')).toBeVisible({ timeout: 8_000 });
	});

	test('complete with undo restores reminder to active list', async ({ asMember }) => {
		await asMember.goto(BASE);

		await addReminder(asMember, {
			title: 'e2e-rem-undo',
			type: 'other',
			dueAt: tomorrow()
		});

		await expect(activeSection(asMember).getByText('e2e-rem-undo')).toBeVisible({
			timeout: 8_000
		});

		// Click the Done button for this specific reminder card
		const reminderCard = activeSection(asMember)
			.locator('div')
			.filter({ hasText: 'e2e-rem-undo' })
			.first();
		await reminderCard.getByRole('button', { name: 'Done' }).click();

		// Toast with Undo button should appear
		const toast = asMember.locator('[role="status"]');
		await expect(toast).toBeVisible({ timeout: 5_000 });
		await expect(toast.getByRole('button', { name: 'Undo' })).toBeVisible();

		// Click Undo
		await toast.getByRole('button', { name: 'Undo' }).click();

		// Toast should disappear and the reminder should be back in the active list
		await expect(toast).toHaveCount(0, { timeout: 5_000 });
		await expect(activeSection(asMember).getByText('e2e-rem-undo')).toBeVisible({ timeout: 5_000 });

		// Should not have moved to the completed section
		// (The seed has a pre-existing completed reminder so <details> is always present;
		// check that this specific reminder is absent from it instead.)
		await completedSection(asMember).locator('summary').click();
		await expect(completedSection(asMember).getByText('e2e-rem-undo')).toHaveCount(0);
	});

	test('Done & Log Event prefills the due time and replaces the reminder in the feed', async ({
		asMember,
		app,
		browser
	}) => {
		const title = `e2e-logev-${Math.random().toString(36).slice(2, 8)}`;
		// Due a few hours back, nudged to 01:30 if that lands just after midnight.
		const due = new Date(Date.now() - 3 * 3_600_000);
		if (due.getHours() < 1) due.setHours(1, 30, 0, 0);
		const pad = (n: number) => String(n).padStart(2, '0');
		const dueAt = `${due.getFullYear()}-${pad(due.getMonth() + 1)}-${pad(due.getDate())}T${pad(due.getHours())}:${pad(due.getMinutes())}`;

		await asMember.goto(BASE);
		await addReminder(asMember, { title, type: 'vet', dueAt });
		await expect(activeSection(asMember).getByText(title)).toBeVisible({ timeout: 8_000 });

		const card = activeSection(asMember).locator('div').filter({ hasText: title }).first();
		await card.getByRole('button', { name: 'Mark as done', exact: true }).click();
		const toast = asMember.locator('[role="status"]');
		await expect(toast).toBeVisible({ timeout: 5_000 });
		await toast.getByRole('button', { name: 'Done & Log Event' }).click();

		await expect(asMember).toHaveURL(new RegExp(`/${COMP}/health`), { timeout: 10_000 });
		await waitForHydration(asMember);
		const occurredAt = asMember.locator('#occurredAt');
		await expect(occurredAt).toBeVisible({ timeout: 8_000 });

		// Same YYYY-MM-DDTHH:mm local formatting as localDatetimeValue.
		const expected = await asMember.evaluate((s) => {
			const d = new Date(s);
			const p = (n: number) => String(n).padStart(2, '0');
			return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
		}, dueAt);
		await expect(occurredAt).toHaveValue(expected);

		await asMember.getByRole('button', { name: 'Save Event' }).click();
		await expect(asMember.getByRole('button', { name: 'Save Event' })).toHaveCount(0, {
			timeout: 8_000
		});

		const feedUrl = await enableAndGetUrl(asMember, '/settings');
		const ctx = await browser.newContext({ baseURL: app.server.baseURL });
		const res = await ctx.request.get(feedUrl);
		expect(res.status()).toBe(200);
		const body = (await res.text()).replace(/\r?\n[ \t]/g, '');
		await ctx.close();
		const blocks = body
			.split('BEGIN:VEVENT')
			.slice(1)
			.filter((b) => /^SUMMARY.*$/m.exec(b)?.[0].includes(title));
		expect(blocks).toHaveLength(1);
		expect(blocks[0]).toMatch(/^CATEGORIES:health/m);
	});

	test('complete without undo commits to completed section', async ({ asMember }) => {
		await asMember.goto(BASE);

		await addReminder(asMember, {
			title: 'e2e-rem-commit',
			type: 'other',
			dueAt: tomorrow()
		});

		await expect(activeSection(asMember).getByText('e2e-rem-commit')).toBeVisible({
			timeout: 8_000
		});

		// Click Done
		const reminderCard = activeSection(asMember)
			.locator('div')
			.filter({ hasText: 'e2e-rem-commit' })
			.first();
		await reminderCard.getByRole('button', { name: 'Done' }).click();

		// Wait for it to appear in the completed section — timeout must outlast the 7s undo window.
		// The seed has a pre-existing completed reminder so <details> is always present;
		// open it immediately and wait for the specific text to appear inside.
		const completed = completedSection(asMember);
		await completed.locator('summary').click();

		// Reminder should be listed as completed (line-through text)
		await expect(completed.getByText('e2e-rem-commit')).toBeVisible({ timeout: 15_000 });

		// Must be gone from the active section
		await expect(activeSection(asMember).getByText('e2e-rem-commit')).toHaveCount(0);
	});

	test('completing recurring reminder spawns next instance', async ({ asMember }) => {
		await asMember.goto(BASE);

		// Due in the past (1 minute ago) so it is actionable immediately
		await addReminder(asMember, {
			title: 'e2e-rem-rec',
			type: 'other',
			dueAt: justPast(),
			recurring: { interval: 1, unit: 'day' }
		});

		await expect(activeSection(asMember).getByText('e2e-rem-rec')).toBeVisible({
			timeout: 8_000
		});

		// Click Done on the recurring reminder
		const reminderCard = activeSection(asMember)
			.locator('div')
			.filter({ hasText: 'e2e-rem-rec' })
			.first();
		await reminderCard.getByRole('button', { name: 'Done' }).click();

		// Wait past the undo window for the completed instance to appear.
		// The seed has a pre-existing completed reminder so <details> is always present;
		// open it immediately and wait for the specific text to appear inside.
		const completed = completedSection(asMember);
		await completed.locator('summary').click();

		// One completed instance
		await expect(completed.getByText('e2e-rem-rec')).toBeVisible({ timeout: 15_000 });

		// One new active instance (the next occurrence, due tomorrow)
		const activeInstances = activeSection(asMember).getByText('e2e-rem-rec');
		await expect(activeInstances).toHaveCount(1, { timeout: 5_000 });
	});

	test('title required — save blocked when empty', async ({ asMember }) => {
		await asMember.goto(BASE);

		await asMember.getByRole('button', { name: 'Add Reminder' }).click();

		// Leave title empty; fill a valid due date so only the title is missing
		await asMember.locator('#dueAt').fill(tomorrow());

		await asMember.getByRole('button', { name: 'Save Reminder' }).click();

		// Browser HTML `required` constraint prevents submission; form stays open
		const titleInput = asMember.locator('#title');
		const valid = await titleInput.evaluate((el) => (el as HTMLInputElement).validity.valid);
		expect(valid).toBe(false);

		// Save button still visible — no redirect/close
		await expect(asMember.getByRole('button', { name: 'Save Reminder' })).toBeVisible();
	});

	test('notes over the limit are refused and stay in the form', async ({ asMember }) => {
		const title = `e2e-rem-long-${Date.now()}`;
		const long = 'x'.repeat(5001);
		const error = asMember.getByText('Note is too long (max 5000 characters).');
		await asMember.goto(BASE);
		await waitForHydration(asMember);
		await asMember.getByRole('button', { name: 'Add Reminder' }).click();
		await asMember.locator('#title').fill(title);
		await asMember.locator('#dueAt').fill(tomorrow());
		await asMember.locator('#description').fill(long);
		await asMember.getByRole('button', { name: 'Save Reminder' }).click();
		await expect(error).toBeInViewport();
		await expect(asMember.locator('#title')).toHaveValue(title);
		await expect(asMember.locator('#description')).toHaveValue(long);

		await asMember.locator('#description').fill('short');
		await asMember.getByRole('button', { name: 'Save Reminder' }).click();
		await expect(asMember.getByRole('button', { name: 'Save Reminder' })).toHaveCount(0);

		// The edit form behaves the same way.
		await asMember.goto(`${BASE}?edit=seed-reminder-1`);
		await waitForHydration(asMember);
		const notes = asMember.locator('#edit-description-seed-reminder-1');
		await notes.fill(long);
		await asMember.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(error).toBeInViewport();
		await expect(notes).toHaveValue(long);
	});

	test('overdue and upcoming reminders sort into their urgency groups', async ({ asMember }) => {
		await asMember.goto(BASE);
		await addReminder(asMember, { title: 'e2e-overdue-grp', type: 'other', dueAt: justPast() });
		await addReminder(asMember, { title: 'e2e-upcoming-grp', type: 'other', dueAt: tomorrow() });

		// The group container is the data-active-group div immediately after each header <p>.
		const groupAfter = (label: string) =>
			asMember.locator('p').filter({ hasText: label }).locator('xpath=following-sibling::div[1]');

		await expect(groupAfter('Overdue').getByText('e2e-overdue-grp')).toBeVisible({
			timeout: 8_000
		});
		await expect(groupAfter('Upcoming').getByText('e2e-upcoming-grp')).toBeVisible({
			timeout: 8_000
		});
		// Cross-check: the overdue item is NOT in the upcoming group.
		await expect(groupAfter('Overdue').getByText('e2e-upcoming-grp')).toHaveCount(0);
	});

	test('editing a reminder via the ?edit deep link does not reopen after saving (#133)', async ({
		asMember
	}) => {
		// The dashboard reminder modal's "Edit in Reminders" button links here.
		await asMember.goto(`${BASE}?edit=seed-reminder-1`);

		const titleInput = asMember.locator('#edit-title-seed-reminder-1');
		await expect(titleInput).toBeVisible({ timeout: 8_000 });

		// Save without changing anything so other specs that read this seed
		// reminder's title are unaffected.
		await asMember.getByRole('button', { name: 'Save', exact: true }).click();

		// The inline edit form must close and stay closed. It used to pop right
		// back open because the post-save reload re-fired the ?edit effect.
		await expect(titleInput).toHaveCount(0, { timeout: 8_000 });
		await asMember.waitForTimeout(800);
		await expect(titleInput).toHaveCount(0);
	});

	test('skip recurring reminder resolves it and spawns next occurrence', async ({ asMember }) => {
		await asMember.goto(BASE);

		await addReminder(asMember, {
			title: 'e2e-rem-skip-commit',
			type: 'medication',
			dueAt: justPast(),
			recurring: { interval: 1, unit: 'month' }
		});

		await expect(activeSection(asMember).getByText('e2e-rem-skip-commit')).toBeVisible({
			timeout: 8_000
		});

		// Click Skip on this specific reminder card
		const reminderCard = activeSection(asMember)
			.locator('div')
			.filter({ hasText: 'e2e-rem-skip-commit' })
			.first();
		await reminderCard.getByRole('button', { name: 'Skip this occurrence' }).click();

		// Toast with a commit button (label "Skip") should appear — commit immediately
		// rather than waiting out the undo window (mirrors the complete-with-undo test).
		const toast = asMember.locator('[role="status"]');
		await expect(toast).toBeVisible({ timeout: 5_000 });
		await toast.getByRole('button', { name: 'Skip' }).click();

		// Skipped occurrence lands in the completed section with the Skipped badge.
		// The title span and the badge are siblings under the same row div, so go
		// up from the (unique) title text to that row rather than filtering a
		// broader ancestor by hasText — the completed list's wrapper div holds
		// every completed card, and hasText there matches on aggregated subtree
		// text, so it would not confine the badge lookup to this row.
		const completed = completedSection(asMember);
		await completed.locator('summary').click();
		await expect(completed.getByText('e2e-rem-skip-commit')).toBeVisible({ timeout: 15_000 });
		const skipRow = completed.getByText('e2e-rem-skip-commit').locator('..');
		await expect(skipRow.getByText('Skipped')).toBeVisible();

		// The next occurrence is active again (exactly one active instance).
		const activeInstances = activeSection(asMember).getByText('e2e-rem-skip-commit');
		await expect(activeInstances).toHaveCount(1, { timeout: 5_000 });
	});

	test('skip undo restores the reminder without spawning', async ({ asMember }) => {
		await asMember.goto(BASE);

		await addReminder(asMember, {
			title: 'e2e-rem-skip-undo',
			type: 'other',
			dueAt: justPast(),
			recurring: { interval: 1, unit: 'week' }
		});

		await expect(activeSection(asMember).getByText('e2e-rem-skip-undo')).toBeVisible({
			timeout: 8_000
		});

		const reminderCard = activeSection(asMember)
			.locator('div')
			.filter({ hasText: 'e2e-rem-skip-undo' })
			.first();
		await reminderCard.getByRole('button', { name: 'Skip this occurrence' }).click();

		// Toast with Undo button should appear
		const toast = asMember.locator('[role="status"]');
		await expect(toast).toBeVisible({ timeout: 5_000 });
		await expect(toast.getByRole('button', { name: 'Undo' })).toBeVisible();

		// Click Undo
		await toast.getByRole('button', { name: 'Undo' }).click();

		// Toast should disappear and the reminder should be back in the active list,
		// with no next occurrence spawned (still exactly one active instance).
		await expect(toast).toHaveCount(0, { timeout: 5_000 });
		await expect(activeSection(asMember).getByText('e2e-rem-skip-undo')).toBeVisible({
			timeout: 5_000
		});
		await expect(activeSection(asMember).getByText('e2e-rem-skip-undo')).toHaveCount(1);

		// Should not have moved to the completed section.
		await completedSection(asMember).locator('summary').click();
		await expect(completedSection(asMember).getByText('e2e-rem-skip-undo')).toHaveCount(0);
	});

	test('one-off reminder has no skip button', async ({ asMember }) => {
		await asMember.goto(BASE);

		await addReminder(asMember, { title: 'e2e-rem-skip-none', type: 'other', dueAt: tomorrow() });

		await expect(activeSection(asMember).getByText('e2e-rem-skip-none')).toBeVisible({
			timeout: 8_000
		});

		const reminderCard = activeSection(asMember)
			.locator('div')
			.filter({ hasText: 'e2e-rem-skip-none' })
			.first();
		await expect(reminderCard.getByRole('button', { name: 'Skip this occurrence' })).toHaveCount(0);
	});

	test('restoring a skipped reminder that was edited into recurring (null seriesId)', async ({
		asMember
	}) => {
		await asMember.goto(BASE);

		// Create as a plain one-off — its seriesId stays null even after the
		// edit below flips isRecurring on, since the update action never sets it.
		await addReminder(asMember, {
			title: 'e2e-rem-restore-null-series',
			type: 'medication',
			dueAt: justPast()
		});

		await expect(activeSection(asMember).getByText('e2e-rem-restore-null-series')).toBeVisible({
			timeout: 8_000
		});

		// Edit it into a recurring reminder (see the ?edit deep-link test above
		// for the same inline-edit shape).
		const reminderCard = activeSection(asMember)
			.locator('div')
			.filter({ hasText: 'e2e-rem-restore-null-series' })
			.first();
		await reminderCard.getByRole('button', { name: 'Edit' }).click();

		// Only one edit form is ever open at a time (editingId is a single
		// value), so these dynamic-id fields are unambiguous on the page.
		await asMember.locator('input[id$="-isRecurring"]').check();
		await asMember.locator('input[id$="-recurrenceInterval"]').fill('1');
		await asMember.locator('select[name="recurrenceUnit"]').selectOption('week');
		await asMember.getByRole('button', { name: 'Save', exact: true }).click();

		// Save closes the edit form; the recurring badge confirms the update landed.
		await expect(activeSection(asMember).getByText('e2e-rem-restore-null-series')).toBeVisible({
			timeout: 8_000
		});

		// Skip it and commit immediately via the toast (mirrors the skip-commit test).
		const skipCard = activeSection(asMember)
			.locator('div')
			.filter({ hasText: 'e2e-rem-restore-null-series' })
			.first();
		await skipCard.getByRole('button', { name: 'Skip this occurrence' }).click();
		const toast = asMember.locator('[role="status"]');
		await expect(toast).toBeVisible({ timeout: 5_000 });
		await toast.getByRole('button', { name: 'Skip' }).click();

		// Skipped instance lands in the completed section; the spawned next
		// occurrence is active — exactly one active instance.
		const completed = completedSection(asMember);
		await completed.locator('summary').click();
		await expect(completed.getByText('e2e-rem-restore-null-series')).toBeVisible({
			timeout: 15_000
		});
		await expect(activeSection(asMember).getByText('e2e-rem-restore-null-series')).toHaveCount(1, {
			timeout: 5_000
		});

		// Restore the skipped (completed) row — this must delete the spawned
		// future instance even though the original reminder's seriesId is null.
		// The title span and the action buttons are cousins (both children of the
		// row's outer flex container), so go up two levels from the title text —
		// one level only reaches the text-row div the badge check above used.
		const completedRow = completed
			.getByText('e2e-rem-restore-null-series')
			.locator('..')
			.locator('..');
		await completedRow.getByRole('button', { name: 'Restore' }).click();

		// Restored row is back in the active section, and the spawned occurrence
		// is gone — exactly one active instance again.
		await expect(activeSection(asMember).getByText('e2e-rem-restore-null-series')).toBeVisible({
			timeout: 8_000
		});
		await expect(activeSection(asMember).getByText('e2e-rem-restore-null-series')).toHaveCount(1, {
			timeout: 5_000
		});

		// No longer listed in the completed section.
		await expect(completed.getByText('e2e-rem-restore-null-series')).toHaveCount(0, {
			timeout: 5_000
		});
	});

	test('caretaker can skip a recurring reminder during their shift', async ({
		asMember,
		asCaretaker
	}) => {
		// seed-reminder-recurring is due outside the active shift window, and the
		// only in-shift seed reminder (seed-reminder-6) is non-recurring, so the
		// care dashboard never surfaces a seeded skippable reminder. Create one
		// via the member page with a due date inside the shift window instead.
		await asMember.goto(BASE);
		await addReminder(asMember, {
			title: 'e2e-rem-skip-caretaker',
			type: 'medication',
			dueAt: justPast(),
			recurring: { interval: 1, unit: 'month' }
		});

		await asCaretaker.goto(`/care/${COMP}`);

		const remindersSection = asCaretaker
			.locator('section')
			.filter({ hasText: 'Upcoming Reminders' });
		await expect(remindersSection.getByText('e2e-rem-skip-caretaker')).toBeVisible({
			timeout: 8_000
		});

		// Other recurring reminders can be left active in-shift by earlier tests
		// in this worker (they share one server/DB for the whole spec file), so
		// scope to this row specifically rather than any Skip button in the
		// section: title span -> its button -> the row div.
		const row = remindersSection.getByText('e2e-rem-skip-caretaker').locator('..').locator('..');
		await row.getByRole('button', { name: 'Skip this occurrence' }).click();

		// Commit immediately via the toast's commit button (label "Skip").
		const toast = asCaretaker.locator('[role="status"]');
		await expect(toast).toBeVisible({ timeout: 5_000 });
		await toast.getByRole('button', { name: 'Skip' }).click();

		// Toast clears and the row leaves the upcoming list (next occurrence is
		// a month out, well outside the shift window).
		await expect(toast).toHaveCount(0, { timeout: 5_000 });
		await expect(remindersSection.getByText('e2e-rem-skip-caretaker')).toHaveCount(0, {
			timeout: 8_000
		});
	});
	test.describe('heads-ups', () => {
		test('add a reminder with two heads-ups and see them on the reminder', async ({ asMember }) => {
			await asMember.goto(BASE);
			await addReminder(asMember, {
				title: 'e2e-rem-lead-add',
				dueAt: tomorrow(),
				leads: ['1 week', '2 days']
			});
			const card = activeSection(asMember).locator('div').filter({ hasText: 'e2e-rem-lead-add' });
			await expect(card.getByText('Heads-up 7 days and 2 days before').first()).toBeVisible({
				timeout: 8_000
			});
		});

		test('edit heads-ups on an active reminder', async ({ asMember }) => {
			await asMember.goto(BASE);
			await addReminder(asMember, {
				title: 'e2e-rem-lead-edit',
				dueAt: tomorrow(),
				leads: ['1 week', '2 days']
			});
			// Cards are direct children of the group container.
			const card = activeSection(asMember).locator('> *').filter({ hasText: 'e2e-rem-lead-edit' });
			await card.getByRole('button', { name: 'Edit', exact: true }).click();
			const week = asMember.getByRole('button', { name: '1 week', exact: true });
			await expect(week).toHaveAttribute('aria-pressed', 'true');
			await week.click();
			await asMember.getByRole('button', { name: 'Save', exact: true }).click();
			await expect(card.getByText('Heads-up 2 days before')).toBeVisible({ timeout: 8_000 });
			await expect(card.getByText('Heads-up 7 days and 2 days before')).toHaveCount(0);
		});

		test('retyping the repeat interval keeps the selected heads-ups', async ({ asMember }) => {
			await asMember.goto(BASE);
			await asMember.getByRole('button', { name: 'Add Reminder' }).click();
			await asMember.locator('#title').fill('e2e-rem-lead-retype');
			await asMember.locator('#dueAt').fill(tomorrow());
			await asMember.locator('#add-isRecurring').check();
			await asMember.locator('#add-recurrenceInterval').fill('30');
			await asMember.locator('select[name="recurrenceUnit"]').selectOption('day');
			const chip = (n: string) => asMember.getByRole('button', { name: n, exact: true });
			await chip('1 week').click();
			await chip('2 days').click();
			// Intermediate value 6 hides the 7-day chip; 60 brings it back still selected.
			await asMember.locator('#add-recurrenceInterval').fill('6');
			await expect(chip('1 week')).toHaveCount(0);
			await asMember.locator('#add-recurrenceInterval').fill('60');
			await expect(chip('1 week')).toHaveAttribute('aria-pressed', 'true');
			await asMember.getByRole('button', { name: 'Save Reminder' }).click();
			const card = activeSection(asMember)
				.locator('> *')
				.filter({ hasText: 'e2e-rem-lead-retype' });
			await expect(card.getByText('Heads-up 7 days and 2 days before')).toBeVisible({
				timeout: 8_000
			});
		});

		test('weekly reminder hides heads-ups a week or longer', async ({ asMember }) => {
			await asMember.goto(BASE);
			await asMember.getByRole('button', { name: 'Add Reminder' }).click();
			const chip = (n: string) => asMember.getByRole('button', { name: n, exact: true });
			await expect(chip('1 week')).toBeVisible();
			await asMember.locator('#add-isRecurring').check();
			await asMember.locator('#add-recurrenceInterval').fill('1');
			await asMember.locator('select[name="recurrenceUnit"]').selectOption('week');
			await expect(chip('2 days')).toBeVisible();
			await expect(chip('1 week')).toHaveCount(0);
			await expect(chip('2 weeks')).toHaveCount(0);
			await expect(chip('30 days')).toHaveCount(0);
		});

		test("a fourth heads-up can't be picked", async ({ asMember }) => {
			await asMember.goto(BASE);
			await asMember.getByRole('button', { name: 'Add Reminder' }).click();
			const chip = (n: string) => asMember.getByRole('button', { name: n, exact: true });
			for (const n of ['1 day', '2 days', '3 days']) await chip(n).click();
			for (const n of ['1 week', '2 weeks', '30 days']) await expect(chip(n)).toBeDisabled();
			await expect(chip('Custom')).toBeDisabled();
			await expect(chip('1 day')).toBeEnabled();
		});

		test('a custom heads-up is added as its own chip and saved', async ({ asMember }) => {
			await asMember.goto(BASE);
			await asMember.getByRole('button', { name: 'Add Reminder' }).click();
			await asMember.locator('#title').fill('e2e-rem-lead-custom');
			await asMember.locator('#dueAt').fill(tomorrow());
			await asMember.getByRole('button', { name: 'Custom', exact: true }).click();
			await asMember.getByLabel('Days before').fill('21');
			await asMember.getByRole('button', { name: 'Add', exact: true }).click();
			const added = asMember.getByRole('button', { name: '21 days', exact: true });
			await expect(added).toHaveAttribute('aria-pressed', 'true');
			await expect(added).toBeFocused();
			await asMember.getByRole('button', { name: 'Save Reminder' }).click();
			const card = activeSection(asMember)
				.locator('> *')
				.filter({ hasText: 'e2e-rem-lead-custom' });
			await expect(card.getByText('Heads-up 21 days before')).toBeVisible({ timeout: 8_000 });
		});

		test('a typed custom heads-up is saved without pressing Add', async ({ asMember }) => {
			await asMember.goto(BASE);
			await asMember.getByRole('button', { name: 'Add Reminder' }).click();
			await asMember.locator('#title').fill('e2e-rem-lead-typed');
			await asMember.locator('#dueAt').fill(tomorrow());
			await asMember.getByRole('button', { name: 'Custom', exact: true }).click();
			await asMember.getByLabel('Days before').fill('45');
			await asMember.getByRole('button', { name: 'Save Reminder' }).click();
			const card = activeSection(asMember).locator('> *').filter({ hasText: 'e2e-rem-lead-typed' });
			await expect(card.getByText('Heads-up 45 days before')).toBeVisible({ timeout: 8_000 });
		});

		test('picking a third chip closes the custom field', async ({ asMember }) => {
			await asMember.goto(BASE);
			await asMember.getByRole('button', { name: 'Add Reminder' }).click();
			const chip = (n: string) => asMember.getByRole('button', { name: n, exact: true });
			await chip('1 day').click();
			await chip('2 days').click();
			await chip('Custom').click();
			await asMember.getByLabel('Days before').fill('21');
			await chip('3 days').click();
			await expect(asMember.getByLabel('Days before')).toHaveCount(0);
			await expect(chip('Custom')).toBeDisabled();
		});

		test('a custom heads-up must be shorter than the repeat', async ({ asMember }) => {
			await asMember.goto(BASE);
			await asMember.getByRole('button', { name: 'Add Reminder' }).click();
			await asMember.locator('#add-isRecurring').check();
			await asMember.locator('#add-recurrenceInterval').fill('1');
			await asMember.locator('select[name="recurrenceUnit"]').selectOption('week');
			await asMember.getByRole('button', { name: 'Custom', exact: true }).click();
			const days = asMember.getByLabel('Days before');
			await days.fill('10');
			// Enter adds (or rejects) the value instead of submitting the form.
			await days.press('Enter');
			await expect(asMember.getByText('Enter a whole number from 1 to 6.')).toBeVisible();
			await expect(asMember.getByRole('button', { name: 'Save Reminder' })).toBeVisible();
			await days.fill('5');
			await days.press('Enter');
			await expect(asMember.getByRole('button', { name: '5 days', exact: true })).toHaveAttribute(
				'aria-pressed',
				'true'
			);
		});
	});
});

test.describe('dose reminders say what Done does', () => {
	function makeDoseReminder(dataDir: string, tag: string) {
		const supplyId = insertCountedSupply(dataDir, {
			name: `e2e-supply-${tag}`,
			unit: 'tablet',
			quantity: 20
		});
		const medicationId = insertMedication(dataDir, {
			companionId: COMP,
			name: `e2e-med-${tag}`,
			supplyId,
			doseUnits: 2
		});
		const reminderId = insertDoseReminder(dataDir, {
			companionId: COMP,
			medicationId,
			title: `e2e-dose-${tag}`,
			dueAt: new Date(Date.now() - 60 * 60 * 1000)
		});
		return {
			name: `e2e-med-${tag}`,
			title: `e2e-dose-${tag}`,
			supply: `e2e-supply-${tag}`,
			quantity: () => supplyQuantity(dataDir, supplyId),
			cleanup: () => {
				deleteReminders(dataDir, [reminderId]);
				deleteMedications(dataDir, [medicationId]);
				deleteSupplies(dataDir, [supplyId]);
			}
		};
	}

	test('reminders page: long note, and the Done button names the medication', async ({
		app,
		asMember
	}) => {
		const d = makeDoseReminder(app.dataDir, 'page');
		try {
			await asMember.goto(BASE);
			await waitForHydration(asMember);
			await expect(
				asMember
					.getByText(`Done logs a dose and takes 2 tablet from ${d.supply}.`)
					.filter({ visible: true })
					.first()
			).toBeVisible({ timeout: 8_000 });
			await expect(
				asMember.getByRole('button', { name: `Log a dose of ${d.name}` }).first()
			).toBeVisible();
		} finally {
			d.cleanup();
		}
	});

	test('household overview and pet dashboard rows show the note before tapping Done', async ({
		app,
		asAdmin
	}) => {
		const d = makeDoseReminder(app.dataDir, 'rows');
		const note = `Done logs a dose and takes 2 tablet from ${d.supply}.`;
		try {
			await asAdmin.goto('/');
			await waitForHydration(asAdmin);
			await expect(asAdmin.getByText(note).filter({ visible: true }).first()).toBeVisible({
				timeout: 8_000
			});
			await asAdmin.goto(`/${COMP}`);
			await waitForHydration(asAdmin);
			await expect(asAdmin.getByText(note).filter({ visible: true }).first()).toBeVisible({
				timeout: 8_000
			});
		} finally {
			d.cleanup();
		}
	});

	test('tapping Done takes exactly the units the note showed from the supply', async ({
		app,
		asAdmin
	}) => {
		const d = makeDoseReminder(app.dataDir, 'stock');
		try {
			await asAdmin.goto(`/${COMP}`);
			await waitForHydration(asAdmin);
			await expect(
				asAdmin.getByText(`Done logs a dose and takes 2 tablet from ${d.supply}.`).first()
			).toBeVisible({ timeout: 8_000 });
			await asAdmin
				.getByRole('button', { name: `Log a dose of ${d.name}` })
				.first()
				.click();
			// Done commits once the undo window (7s) runs out.
			await expect.poll(() => d.quantity(), { timeout: 20_000 }).toBe(18);
		} finally {
			d.cleanup();
		}
	});

	test('dashboard: the reminder detail shows the long note', async ({ app, asAdmin }) => {
		const d = makeDoseReminder(app.dataDir, 'dash');
		try {
			await asAdmin.goto('/');
			await waitForHydration(asAdmin);
			await expect(
				asAdmin.getByRole('button', { name: `Log a dose of ${d.name}` }).first()
			).toBeVisible({ timeout: 8_000 });
			await asAdmin.getByText(d.title, { exact: true }).first().click();
			await expect(
				asAdmin
					.getByRole('dialog')
					.getByText(`Done logs a dose and takes 2 tablet from ${d.supply}.`)
			).toBeVisible();
		} finally {
			d.cleanup();
		}
	});
});

test.describe('medication picker', () => {
	test('link a Medication reminder from the edit form and Done logs a dose', async ({
		asMember,
		app
	}) => {
		const name = `e2e-link-${Date.now()}`;
		const medId = insertMedication(app.dataDir, { companionId: COMP, name });
		try {
			await asMember.goto(BASE);
			await waitForHydration(asMember);
			await addReminder(asMember, {
				title: `${name}-r`,
				type: 'medication',
				dueAt: justPast()
			});
			const card = () =>
				activeSection(asMember)
					.locator('div')
					.filter({ hasText: `${name}-r` })
					.first();
			await expect(card()).toBeVisible({ timeout: 8_000 });
			await card().getByRole('button', { name: 'Edit', exact: true }).click();
			await asMember.getByLabel('Medication', { exact: true }).selectOption({ label: name });
			await asMember.getByRole('button', { name: 'Save', exact: true }).click();

			await expect(card().getByRole('link', { name: `Medication: ${name}` })).toBeVisible({
				timeout: 8_000
			});
			await card()
				.getByRole('button', { name: `Log a dose of ${name}` })
				.click();
			// Done commits once the undo window runs out.
			await expect.poll(() => dosesFor(app.dataDir, medId).length, { timeout: 20_000 }).toBe(1);
		} finally {
			deleteMedications(app.dataDir, [medId]);
		}
	});

	test('the picker shows only for the Medication type', async ({ asMember, app }) => {
		const medId = insertMedication(app.dataDir, {
			companionId: COMP,
			name: `e2e-pick-${Date.now()}`
		});
		try {
			await asMember.goto(BASE);
			await waitForHydration(asMember);
			await asMember.getByRole('button', { name: 'Add Reminder' }).click();
			const picker = asMember.getByLabel('Medication', { exact: true });
			await asMember.locator('select[name="type"]').selectOption('vet');
			await expect(picker).toHaveCount(0);
			await asMember.locator('select[name="type"]').selectOption('medication');
			await expect(picker).toBeVisible();
		} finally {
			deleteMedications(app.dataDir, [medId]);
		}
	});
});
