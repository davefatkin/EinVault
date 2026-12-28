import path from 'node:path';
import Database from 'better-sqlite3';
import type { Page } from '@playwright/test';
import { test, expect, type AppWorker } from '../lib/fixtures';
import { waitForHydration } from '../lib/hydration';
import { createCompanionViaUi, deleteCompanionByName } from '../lib/companions';
import { todayUTC } from '../lib/dates';

function openDb(app: AppWorker) {
	const sqlite = new Database(path.join(app.dataDir, 'einvault.db'));
	sqlite.pragma('foreign_keys = ON');
	return sqlite;
}

/**
 * Removes what a test created. Expenses go first: they are found through their
 * pets, and one without a title can't be found once its pet is gone.
 */
function cleanup(app: AppWorker, made: { pets: string[]; supplies?: string[] }) {
	const sqlite = openDb(app);
	try {
		for (const name of made.pets) {
			sqlite
				.prepare(
					`DELETE FROM expenses WHERE id IN (
						SELECT ec.expense_id FROM expense_companions ec
						JOIN companions c ON c.id = ec.companion_id WHERE c.name = ?)`
				)
				.run(name);
		}
		for (const name of made.supplies ?? []) {
			sqlite.prepare('DELETE FROM supplies WHERE name = ?').run(name);
		}
	} finally {
		sqlite.close();
	}
	for (const name of made.pets) deleteCompanionByName(app.dataDir, name);
}

/** Puts a one-line expense for one pet straight into the worker's DB. */
function insertExpense(
	app: AppWorker,
	opts: { companionId: string; spentOn: string; category: string; amountMinor: number }
) {
	const id = `e2e-expense-${Date.now()}-${Math.random().toString(36).slice(2)}`;
	const sqlite = openDb(app);
	try {
		sqlite
			.prepare("INSERT INTO expenses (id, spent_on, currency) VALUES (?, ?, 'USD')")
			.run(id, opts.spentOn);
		sqlite
			.prepare(
				'INSERT INTO expense_lines (id, expense_id, category, amount_minor, position) VALUES (?, ?, ?, ?, 0)'
			)
			.run(`${id}-line`, id, opts.category, opts.amountMinor);
		sqlite
			.prepare('INSERT INTO expense_companions (expense_id, companion_id) VALUES (?, ?)')
			.run(id, opts.companionId);
	} finally {
		sqlite.close();
	}
}

/** `YYYY-MM` this many months before the server's current month. */
function monthsAgo(count: number): string {
	const [y, m] = todayUTC().split('-').map(Number);
	return new Date(Date.UTC(y, m - 1 - count)).toISOString().slice(0, 7);
}

function monthName(ym: string): string {
	return new Intl.DateTimeFormat('en', {
		month: 'long',
		year: 'numeric',
		timeZone: 'UTC'
	}).format(new Date(`${ym}-01T12:00:00Z`));
}

/** Adds a counted supply in Food whose starting stock cost $12.50 today. */
async function buyFood(page: Page, petId: string, name: string) {
	await page.goto(`/${petId}/supplies/new`);
	await waitForHydration(page);
	await page.locator('#supply-name').fill(name);
	await page.locator('#supply-category').selectOption('food');
	await page.locator('#supply-startingQuantity').fill('4');
	await page.locator('#supply-cost').fill('12.50');
	await page.getByRole('button', { name: 'Save supply' }).click();
	await expect(page).toHaveURL(/\/supplies\/(?!new$)[^/]+$/, { timeout: 8_000 });
	return new URL(page.url()).pathname;
}

test.describe('spending page', () => {
	test('a supply purchase shows in the total, its category and the entries', async ({
		asMember,
		app
	}) => {
		const stamp = Date.now();
		const pet = `Spender ${stamp}`;
		const supply = `Kibble ${stamp}`;
		try {
			const petId = await createCompanionViaUi(asMember, pet);

			// With nothing recorded there is only the empty state, no controls.
			await asMember.goto(`/${petId}/spending`);
			await expect(asMember.getByText('No costs yet')).toBeVisible();
			await expect(asMember.getByRole('link', { name: 'All time' })).toHaveCount(0);

			const supplyPath = await buyFood(asMember, petId, supply);
			await asMember.goto(`/${petId}/spending`);
			await expect(asMember.getByTestId('spending-total')).toHaveText('$12.50');

			const food = asMember.getByRole('region', { name: 'By category' }).getByRole('link');
			await expect(food).toHaveCount(1);
			await expect(food).toContainText('Food');
			await expect(food).toContainText('$12.50');
			await expect(food).toContainText('100%');

			const entries = asMember.getByRole('region', { name: 'Entries' });
			const row = entries.getByRole('listitem').filter({ hasText: supply });
			await expect(row).toContainText('from Supplies');
			await expect(row).toContainText('$12.50');
			await expect(row.getByRole('link', { name: supply })).toHaveAttribute('href', supplyPath);

			// The month's bar opens that month, with the same cost.
			const month = todayUTC().slice(0, 7);
			await asMember.getByRole('link', { name: `${monthName(month)}: $12.50` }).click();
			await expect(asMember).toHaveURL(new RegExp(`period=month&at=${month}`));
			await expect(asMember.getByTestId('spending-total')).toHaveText('$12.50');
		} finally {
			cleanup(app, { pets: [pet], supplies: [supply] });
		}
	});

	test('months step back to the oldest entry and keep the category', async ({ asMember, app }) => {
		const pet = `Stepper ${Date.now()}`;
		try {
			const petId = await createCompanionViaUi(asMember, pet);
			insertExpense(app, {
				companionId: petId,
				spentOn: todayUTC(),
				category: 'toys',
				amountMinor: 1400
			});
			insertExpense(app, {
				companionId: petId,
				spentOn: `${monthsAgo(2)}-15`,
				category: 'medical',
				amountMinor: 9900
			});

			await asMember.goto(`/${petId}/spending`);
			await waitForHydration(asMember);
			await asMember.getByRole('link', { name: 'Month', exact: true }).click();
			await expect(asMember).toHaveURL(/period=month/);
			await expect(asMember.getByTestId('spending-total')).toHaveText('$14.00');
			await expect(asMember.getByRole('link', { name: 'Next period' })).toHaveCount(0);

			const previous = asMember.getByRole('link', { name: 'Previous period' });
			await previous.click();
			await expect(asMember.getByText('Nothing recorded in this period.')).toBeVisible();
			await expect(asMember).toHaveURL(/period=month/);
			await expect(asMember.getByText(monthName(monthsAgo(1)))).toBeVisible();

			await previous.click();
			await expect(asMember.getByTestId('spending-total')).toHaveText('$99.00');
			await expect(previous).toHaveCount(0);

			// A filter leaves the total alone and stays on when the period changes.
			await asMember.goto(`/${petId}/spending?period=all`);
			await waitForHydration(asMember);
			await asMember
				.getByRole('region', { name: 'By category' })
				.getByRole('link', { name: /^Toys/ })
				.click();
			await expect(asMember).toHaveURL(/category=toys/);
			await expect(asMember.getByTestId('spending-total')).toHaveText('$113.00');
			const rows = asMember.getByRole('region', { name: 'Entries' }).getByRole('listitem');
			await expect(rows).toHaveCount(1);
			// No title, so the row goes by its category.
			await expect(rows.getByRole('link', { name: 'Toys' })).toBeVisible();
			await asMember.getByRole('link', { name: 'Month', exact: true }).click();
			await expect(asMember).toHaveURL(/period=month.*category=toys/);
			await asMember.getByRole('link', { name: 'Show all categories' }).click();
			await expect(asMember).not.toHaveURL(/category=/);
		} finally {
			cleanup(app, { pets: [pet] });
		}
	});

	test('a caretaker gets no spending page and no spending data', async ({
		asMember,
		asCaretaker,
		app
	}) => {
		const stamp = Date.now();
		const pet = `Private ${stamp}`;
		try {
			const petId = await createCompanionViaUi(asMember, pet);
			insertExpense(app, {
				companionId: petId,
				spentOn: todayUTC(),
				category: 'medical',
				amountMinor: 7_654_321
			});
			// The owner's data holds the amount, so its absence below means something.
			const dataUrl = `/${petId}/spending/__data.json`;
			expect(await (await asMember.request.get(dataUrl)).text()).toContain('7654321');

			await asCaretaker.goto(`/${petId}/spending`);
			await expect(asCaretaker).toHaveURL(/\/care(\/|$)/);
			const res = await asCaretaker.request.get(dataUrl, { maxRedirects: 0 });
			const body = await res.text();
			expect(JSON.parse(body)).toMatchObject({ type: 'redirect', location: '/care' });
			expect(body).not.toContain('7654321');
		} finally {
			cleanup(app, { pets: [pet] });
		}
	});
});
