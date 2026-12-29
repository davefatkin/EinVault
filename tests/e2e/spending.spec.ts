import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { Page } from '@playwright/test';
import { startAppServer, type AppServer } from '../lib/app-server';
import { test, expect, type AppWorker } from '../lib/fixtures';
import { waitForHydration } from '../lib/hydration';
import { createCompanionViaUi, deleteCompanionByName } from '../lib/companions';
import { todayUTC } from '../lib/dates';
import { pdfUpload, pngUpload } from '../lib/files';
import { createSeededDb, SEED } from '../lib/seed';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');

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

/** Puts a one-line expense for one pet straight into the worker's DB and returns its id. */
function insertExpense(
	app: AppWorker,
	opts: {
		companionId: string | string[];
		spentOn: string;
		category: string;
		amountMinor: number;
		currency?: string;
	}
) {
	const id = `e2e-expense-${Date.now()}-${Math.random().toString(36).slice(2)}`;
	const sqlite = openDb(app);
	try {
		sqlite
			.prepare('INSERT INTO expenses (id, spent_on, currency) VALUES (?, ?, ?)')
			.run(id, opts.spentOn, opts.currency ?? 'USD');
		sqlite
			.prepare(
				'INSERT INTO expense_lines (id, expense_id, category, amount_minor, position) VALUES (?, ?, ?, ?, 0)'
			)
			.run(`${id}-line`, id, opts.category, opts.amountMinor);
		const addPet = sqlite.prepare(
			'INSERT INTO expense_companions (expense_id, companion_id) VALUES (?, ?)'
		);
		for (const companionId of [opts.companionId].flat()) addPet.run(id, companionId);
	} finally {
		sqlite.close();
	}
	return id;
}

function archive(app: AppWorker, companionId: string) {
	const sqlite = openDb(app);
	try {
		sqlite.prepare('UPDATE companions SET is_active = 0 WHERE id = ?').run(companionId);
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

const amount = (page: Page, line = 0) => page.locator(`#expense-amount-${line}`);
const category = (page: Page, line = 0) => page.locator(`#expense-category-${line}`);
const entries = (page: Page) => page.getByRole('region', { name: 'Entries' }).getByRole('listitem');

async function openNewExpense(page: Page, petId: string) {
	await page.goto(`/${petId}/spending/new`);
	await waitForHydration(page);
}

/** Saves the expense form and waits for the expense's own page; returns its path. */
async function saveExpense(page: Page): Promise<string> {
	await page.getByRole('button', { name: 'Save expense' }).click();
	await expect(page).toHaveURL(/\/spending\/(?!new)[^/?]+$/, { timeout: 8_000 });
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

			// With nothing recorded there is only the empty state, no period controls.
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

			// A category with nothing in a month that has other costs.
			await asMember.goto(`/${petId}/spending?period=month&at=${monthsAgo(2)}&category=toys`);
			await expect(asMember.getByTestId('spending-total')).toHaveText('$99.00');
			await expect(asMember.getByText('Nothing in this category in this period.')).toBeVisible();
			await expect(asMember.getByText('Nothing recorded in this period.')).toHaveCount(0);
		} finally {
			cleanup(app, { pets: [pet] });
		}
	});

	test('all pets lists a shared cost once and splits it by pet', async ({ asMember, app }) => {
		const stamp = Date.now();
		const pets = [`Pack A ${stamp}`, `Pack B ${stamp}`];
		try {
			const first = await createCompanionViaUi(asMember, pets[0]);
			const second = await createCompanionViaUi(asMember, pets[1]);
			insertExpense(app, {
				companionId: [first, second],
				spentOn: todayUTC(),
				category: 'boarding',
				amountMinor: 2000
			});
			insertExpense(app, {
				companionId: second,
				spentOn: todayUTC(),
				category: 'toys',
				amountMinor: 500
			});

			// Other tests' costs are in the all-pets view too, so only these pets' own are checked.
			await asMember.goto(`/${first}/spending?category=boarding&show=2`);
			await waitForHydration(asMember);
			const scope = asMember.getByRole('navigation', { name: 'Whose costs' });
			const onlyPet = scope.getByRole('link', { name: pets[0] });
			const allPets = scope.getByRole('link', { name: 'All pets' });
			await expect(onlyPet).toHaveAttribute('aria-current', 'page');
			await expect(asMember.getByRole('region', { name: 'By pet' })).toHaveCount(0);

			await allPets.click();
			await expect(asMember).toHaveURL(/\?period=year&at=\d{4}&pets=all&category=boarding$/);
			await expect(allPets).toHaveAttribute('aria-current', 'page');
			const shared = entries(asMember).filter({ hasText: pets[0] });
			await expect(shared).toHaveCount(1);
			await expect(shared).toContainText(`${pets[0]} and ${pets[1]}`);
			await expect(shared).toContainText('$20.00');
			await expect(shared).not.toContainText(' of ');

			const byPet = asMember.getByRole('region', { name: 'By pet' }).getByRole('listitem');
			await expect(byPet.filter({ hasText: pets[0] })).toContainText('$10.00');
			await expect(byPet.filter({ hasText: pets[1] })).toContainText('$15.00');
			await expect(byPet.getByRole('link')).toHaveCount(0);

			await asMember.getByRole('link', { name: 'Month', exact: true }).click();
			await expect(asMember).toHaveURL(/period=month&at=[\d-]+&pets=all&category=boarding$/);
			await asMember.getByRole('link', { name: 'Show all categories' }).click();
			await expect(asMember).toHaveURL(/pets=all$/);

			await onlyPet.click();
			await expect(asMember).toHaveURL(/period=month&at=[\d-]+$/);
			await expect(asMember.getByTestId('spending-total')).toHaveText('$10.00');
		} finally {
			cleanup(app, { pets });
		}
	});

	test('an expense goes back to the list it was opened from', async ({ asMember, app }) => {
		const stamp = Date.now();
		const pets = [`Back A ${stamp}`, `Back B ${stamp}`];
		try {
			const first = await createCompanionViaUi(asMember, pets[0]);
			const second = await createCompanionViaUi(asMember, pets[1]);
			const month = monthsAgo(3);
			const id = insertExpense(app, {
				companionId: [first, second],
				spentOn: `${month}-15`,
				category: 'grooming',
				amountMinor: 3300
			});
			const query = `?period=month&at=${month}&pets=all&category=grooming`;
			// Anything the list doesn't know stays behind.
			await asMember.goto(`/${first}/spending${query}&next=https://example.com`);
			await waitForHydration(asMember);
			await entries(asMember).filter({ hasText: pets[0] }).getByRole('link').click();
			await expect(asMember).toHaveURL(`${app.server.baseURL}/${first}/spending/${id}${query}`);
			await expect(asMember.getByTestId('expense-total')).toHaveText('$16.50 of $33.00');

			// Opening the form and leaving it again keeps the way back.
			await asMember.getByRole('link', { name: 'Edit', exact: true }).click();
			await asMember.getByRole('link', { name: 'Cancel' }).click();
			await expect(asMember).toHaveURL(`${app.server.baseURL}/${first}/spending/${id}${query}`);

			const back = asMember.getByRole('main').getByRole('link', { name: 'Spending', exact: true });
			await back.click();
			await expect(asMember).toHaveURL(`${app.server.baseURL}/${first}/spending${query}`);
			await expect(asMember.getByText(monthName(month))).toBeVisible();
			await expect(asMember.getByRole('link', { name: 'All pets' })).toHaveAttribute(
				'aria-current',
				'page'
			);
			await expect(entries(asMember).filter({ hasText: pets[0] })).toContainText('$33.00');

			// Opened from anywhere else, it goes back to the plain list.
			await asMember.goto(`/${first}/spending/${id}`);
			await expect(back).toHaveAttribute('href', `/${first}/spending`);
		} finally {
			cleanup(app, { pets });
		}
	});

	test('each currency names its own breakdown', async ({ asMember, app }) => {
		const pet = `Traveler ${Date.now()}`;
		try {
			const petId = await createCompanionViaUi(asMember, pet);
			const cost = { companionId: petId, spentOn: todayUTC(), category: 'toys' };
			insertExpense(app, { ...cost, amountMinor: 1400 });
			insertExpense(app, { ...cost, amountMinor: 900, currency: 'EUR' });
			await asMember.goto(`/${petId}/spending`);
			for (const total of ['$14.00', '€9.00']) {
				const breakdown = asMember.getByRole('region', {
					name: `By category ${total}`,
					exact: true
				});
				await expect(breakdown.getByRole('link')).toContainText(total);
			}
		} finally {
			cleanup(app, { pets: [pet] });
		}
	});

	test('a pet with no costs can still reach all pets, read-only once archived', async ({
		asMember,
		app
	}) => {
		const stamp = Date.now();
		const pets = [`Idle ${stamp}`, `Busy ${stamp}`];
		try {
			const idle = await createCompanionViaUi(asMember, pets[0]);
			const busy = await createCompanionViaUi(asMember, pets[1]);
			insertExpense(app, {
				companionId: busy,
				spentOn: todayUTC(),
				category: 'toys',
				amountMinor: 500
			});

			await asMember.goto(`/${idle}/spending`);
			await waitForHydration(asMember);
			await expect(asMember.getByText('No costs yet')).toBeVisible();
			await asMember.getByRole('link', { name: 'All pets' }).click();
			await expect(entries(asMember).filter({ hasText: pets[1] })).toContainText('$5.00');
			await expect(asMember.getByRole('link', { name: 'Add expense' })).toHaveAttribute(
				'href',
				`/${idle}/spending/new`
			);

			archive(app, idle);
			await asMember.reload();
			await expect(entries(asMember).filter({ hasText: pets[1] })).toBeVisible();
			await expect(asMember.getByRole('link', { name: 'Add expense' })).toHaveCount(0);
		} finally {
			cleanup(app, { pets });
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

test.describe('expenses', () => {
	test('an amount and a category are enough', async ({ asMember, app }) => {
		const pet = `Quick ${Date.now()}`;
		try {
			const petId = await createCompanionViaUi(asMember, pet);
			await asMember.goto(`/${petId}/spending`);
			await waitForHydration(asMember);
			await asMember.getByRole('link', { name: 'Add expense' }).first().click();
			await expect(asMember).toHaveURL(new RegExp(`/${petId}/spending/new$`));
			await amount(asMember).fill('14.00');
			await category(asMember).selectOption('toys');
			const path = await saveExpense(asMember);
			await expect(asMember.getByRole('heading', { name: 'Toys' })).toBeVisible();
			await expect(asMember.getByTestId('expense-total')).toHaveText('$14.00');

			// Going back to the form and leaving it again adds nothing.
			await asMember.goBack();
			await expect(asMember.getByRole('heading', { name: 'Add expense' })).toBeVisible();
			await asMember.goto(`/${petId}/spending`);
			await expect(entries(asMember)).toHaveCount(1);
			await expect(entries(asMember)).toContainText('$14.00');
			await expect(entries(asMember).getByRole('link', { name: 'Toys' })).toHaveAttribute(
				'href',
				path
			);
		} finally {
			cleanup(app, { pets: [pet] });
		}
	});

	test('an expense is split, joined again, repeated and deleted', async ({ asMember, app }) => {
		const pet = `Splitter ${Date.now()}`;
		try {
			const petId = await createCompanionViaUi(asMember, pet);
			await openNewExpense(asMember, petId);
			await asMember.locator('#expense-title').fill('Big order');
			await asMember.locator('#expense-merchant').fill('Pet Shop');
			await asMember.locator('#expense-date').fill(`${monthsAgo(1)}-15`);
			await asMember.locator('#expense-receipt').setInputFiles(pngUpload('receipt.png'));
			await amount(asMember).fill('60');
			await category(asMember).selectOption('food');
			// The split starts with what was typed, and each category goes on one line.
			await asMember.getByRole('button', { name: 'Split by category' }).click();
			await expect(amount(asMember)).toHaveValue('60');
			await expect(amount(asMember, 1)).toBeFocused();
			await expect(category(asMember, 1).locator('option[value=food]')).toBeDisabled();
			await amount(asMember, 1).fill('1,234');
			await category(asMember, 1).selectOption('toys');
			const splitTotal = asMember.getByTestId('split-total');
			await expect(splitTotal).toHaveText('–');
			await amount(asMember, 1).fill('14');
			await expect(splitTotal).toHaveText('$74.00');
			await asMember.getByRole('button', { name: 'Add line' }).click();
			await amount(asMember, 2).fill('10');
			await category(asMember, 2).selectOption('supplies');
			await expect(splitTotal).toHaveText('$84.00');
			const path = await saveExpense(asMember);
			await expect(asMember.getByTestId('expense-total')).toHaveText('$84.00');
			const lines = asMember.getByRole('main').getByRole('listitem');
			await expect(lines).toHaveText([/Food\s*\$60\.00/, /Toys\s*\$14\.00/, /Supplies\s*\$10\.00/]);
			await expect(asMember.getByRole('link', { name: 'Receipt: Big order' })).toBeVisible();

			await asMember.goto(`/${petId}/spending?period=all`);
			await waitForHydration(asMember);
			const breakdown = asMember.getByRole('region', { name: 'By category' });
			await expect(breakdown.getByRole('link')).toHaveCount(3);
			await breakdown.getByRole('link', { name: /^Toys/ }).click();
			await expect(asMember).toHaveURL(/category=toys/);
			await expect(entries(asMember).filter({ hasText: 'Big order' })).toContainText('$14.00');

			// Removing the first line keeps the others as typed; at one line the total goes away.
			await asMember.goto(`${path}/edit`);
			await waitForHydration(asMember);
			await asMember.getByRole('button', { name: 'Remove line' }).first().click();
			await expect(amount(asMember)).toHaveValue('14.00');
			await expect(category(asMember)).toHaveValue('toys');
			await asMember.getByRole('button', { name: 'Remove line' }).last().click();
			await expect(asMember.getByRole('button', { name: 'Split by category' })).toBeVisible();
			await expect(splitTotal).toHaveCount(0);
			// The receipt is linked by name, in place of the file field.
			await expect(asMember.getByText('Receipt: Big order')).toBeVisible();
			await expect(asMember.locator('#expense-receipt')).toHaveCount(0);
			expect(await saveExpense(asMember)).toBe(path);
			await expect(asMember.getByTestId('expense-total')).toHaveText('$14.00');

			await asMember.getByRole('link', { name: 'Log again' }).click();
			await expect(asMember.locator('#expense-title')).toHaveValue('Big order');
			await expect(asMember.locator('#expense-merchant')).toHaveValue('Pet Shop');
			await expect(amount(asMember)).toHaveValue('14.00');
			await expect(asMember.locator('#expense-date')).toHaveValue(todayUTC());
			await expect(asMember.locator('#expense-receipt')).toBeVisible();
			const again = await saveExpense(asMember);
			expect(again).not.toBe(path);
			await expect(asMember.getByRole('link', { name: 'Receipt: Big order' })).toHaveCount(0);

			await asMember.getByRole('button', { name: 'Delete', exact: true }).click();
			const confirm = asMember.getByRole('dialog');
			await expect(confirm).toContainText('A receipt stays on the Documents page.');
			await confirm.getByRole('button', { name: 'Delete' }).click();
			await expect(asMember).toHaveURL(new RegExp(`/${petId}/spending$`), { timeout: 8_000 });
			await asMember.goto(`/${petId}/spending?period=all`);
			await expect(entries(asMember)).toHaveCount(1);
			await expect(entries(asMember).getByRole('link')).toHaveAttribute(
				'href',
				`${path}?period=all`
			);

			// Removing the link brings the receipt field back and leaves the document alone.
			await asMember.goto(`${path}/edit`);
			await waitForHydration(asMember);
			await asMember.getByRole('button', { name: 'Remove link' }).click();
			await expect(asMember.locator('#expense-receipt')).toBeFocused();
			await saveExpense(asMember);
			await expect(asMember.getByRole('link', { name: 'Receipt: Big order' })).toHaveCount(0);
			await asMember.goto(`/${petId}/documents`);
			await expect(asMember.getByText('Receipt: Big order')).toBeVisible();
		} finally {
			cleanup(app, { pets: [pet] });
		}
	});

	test('a shared expense shows each pet its half', async ({ asMember, app }) => {
		const stamp = Date.now();
		const pets = [`Half A ${stamp}`, `Half B ${stamp}`];
		try {
			const first = await createCompanionViaUi(asMember, pets[0]);
			const second = await createCompanionViaUi(asMember, pets[1]);
			await openNewExpense(asMember, first);
			await amount(asMember).fill('20');
			await category(asMember).selectOption('grooming');
			const checks = asMember.getByRole('group', { name: 'For' });
			await expect(checks.getByRole('checkbox', { name: pets[0] })).toBeChecked();
			await checks.getByRole('checkbox', { name: pets[1] }).check();
			await saveExpense(asMember);
			await expect(asMember.getByTestId('expense-total')).toHaveText('$10.00 of $20.00');
			await expect(asMember.getByText(`${pets[0]} and ${pets[1]}`)).toBeVisible();
			for (const petId of [first, second]) {
				await asMember.goto(`/${petId}/spending`);
				await expect(asMember.getByTestId('spending-total')).toHaveText('$10.00');
				await expect(entries(asMember)).toContainText('$10.00 of $20.00');
			}
		} finally {
			cleanup(app, { pets });
		}
	});

	test('a refused amount keeps what was typed', async ({ asMember, app }) => {
		const pet = `Typo ${Date.now()}`;
		try {
			const petId = await createCompanionViaUi(asMember, pet);
			await openNewExpense(asMember, petId);
			await amount(asMember).fill('1,234');
			await category(asMember).selectOption('medical');
			await asMember.locator('#expense-note').fill('Surgery');
			await asMember.getByRole('button', { name: 'Save expense' }).click();
			await expect(asMember.getByRole('alert')).toHaveText('Enter a valid cost.');
			await expect(asMember.getByRole('alert')).toBeInViewport();
			await expect(amount(asMember)).toHaveValue('1,234');
			await expect(category(asMember)).toHaveValue('medical');
			await expect(asMember.locator('#expense-note')).toHaveValue('Surgery');
			// The form still saves once the amount is fixed.
			await amount(asMember).fill('1234');
			await saveExpense(asMember);
			await expect(asMember.getByTestId('expense-total')).toHaveText('$1,234.00');
		} finally {
			cleanup(app, { pets: [pet] });
		}
	});

	test('a save that gets no answer keeps the form, and a retry saves it', async ({
		asMember,
		app
	}) => {
		const pet = `Offline ${Date.now()}`;
		const createUrl = /\/spending\/new\?\/create$/;
		try {
			const petId = await createCompanionViaUi(asMember, pet);
			await openNewExpense(asMember, petId);
			await asMember.locator('#expense-title').fill('Big order');
			await amount(asMember).fill('1,234');
			await category(asMember).selectOption('food');
			await asMember.getByRole('button', { name: 'Split by category' }).click();
			await amount(asMember, 1).fill('14');
			await category(asMember, 1).selectOption('toys');
			const receipt = asMember.locator('#expense-receipt');
			await receipt.setInputFiles(pngUpload('receipt.png'));
			const save = asMember.getByRole('button', { name: 'Save expense' });
			const alert = asMember.getByRole('alert');
			await save.click();
			await expect(alert).toHaveText('Enter a valid cost.');

			// The unanswered save replaces the older message and nothing else.
			await amount(asMember).fill('60');
			await asMember.route(createUrl, (route) => route.abort());
			await save.click();
			await expect(alert).toHaveText(
				"Couldn't confirm the save. What you entered is still here, but check the Spending page before trying again, in case it went through."
			);
			await expect(alert).toBeInViewport();
			await expect(asMember.locator('#expense-title')).toHaveValue('Big order');
			await expect(amount(asMember)).toHaveValue('60');
			await expect(amount(asMember, 1)).toHaveValue('14');
			await expect(category(asMember, 1)).toHaveValue('toys');
			await expect(receipt).toHaveValue(/receipt\.png$/);
			await expect(save).toBeEnabled();

			// While the retry is on its way no message shows.
			await asMember.unroute(createUrl);
			const held = Promise.withResolvers<void>();
			await asMember.route(createUrl, async (route) => {
				await held.promise;
				await route.continue();
			});
			await save.click();
			await expect(asMember.getByRole('button', { name: 'Saving…' })).toBeDisabled();
			await expect(alert).toHaveCount(0);
			held.resolve();
			await expect(asMember).toHaveURL(/\/spending\/(?!new)[^/?]+$/, { timeout: 8_000 });
			await expect(asMember.getByTestId('expense-total')).toHaveText('$74.00');
			await expect(asMember.getByRole('link', { name: 'Receipt: Big order' })).toBeVisible();
			await asMember.goto(`/${petId}/spending`);
			await expect(entries(asMember)).toHaveCount(1);
		} finally {
			cleanup(app, { pets: [pet] });
		}
	});

	test('an expired session keeps the form, and signing in elsewhere lets it save', async ({
		app,
		browser
	}) => {
		const pet = `Expired ${Date.now()}`;
		const user = SEED.resetUser;
		// Another spec changes this user's password; put the seeded one back.
		const setUp = openDb(app);
		setUp
			.prepare(
				'UPDATE users SET password_hash = (SELECT password_hash FROM users WHERE id = ?) WHERE id = ?'
			)
			.run(SEED.member.id, user.id);
		setUp.close();
		const ctx = await browser.newContext({ baseURL: app.server.baseURL });
		const signIn = async (page: Page) => {
			await page.goto('/auth/login');
			await page.getByLabel('Username').fill(user.username);
			await page.getByLabel('Password').fill(SEED.password);
			await page.getByRole('button', { name: 'Sign in' }).click();
			await expect(page).not.toHaveURL(/auth\/login/, { timeout: 10_000 });
		};
		try {
			const page = await ctx.newPage();
			await signIn(page);
			const petId = await createCompanionViaUi(page, pet);
			await openNewExpense(page, petId);
			await page.locator('#expense-title').fill('Rope');
			await amount(page).fill('14');
			await category(page).selectOption('toys');
			const receipt = page.locator('#expense-receipt');
			await receipt.setInputFiles(pngUpload('receipt.png'));

			const sqlite = openDb(app);
			sqlite.prepare('UPDATE sessions SET expires_at = 1 WHERE user_id = ?').run(user.id);
			sqlite.close();
			await page.getByRole('button', { name: 'Save expense' }).click();
			await expect(page.getByRole('alert')).toHaveText(
				'You need to sign in again to save this. Sign in from another tab, then come back and save. What you entered is still here.'
			);
			await expect(page.locator('#expense-title')).toHaveValue('Rope');
			await expect(amount(page)).toHaveValue('14');
			await expect(receipt).toHaveValue(/receipt\.png$/);

			await signIn(await ctx.newPage());
			await saveExpense(page);
			await expect(page.getByTestId('expense-total')).toHaveText('$14.00');
			await expect(page.getByRole('link', { name: 'Receipt: Rope' })).toBeVisible();
		} finally {
			await ctx.close();
			cleanup(app, { pets: [pet] });
		}
	});

	test('a receipt over the body limit is named as the reason', async ({ browser }, testInfo) => {
		const dir = path.join(REPO_ROOT, '.test-data', `spending-body-limit-${testInfo.testId}`);
		const dbPath = createSeededDb(dir);
		let server: AppServer | undefined;
		try {
			server = await startAppServer({ dbPath, env: { BODY_SIZE_LIMIT: '1M' } });
			const ctx = await browser.newContext({ baseURL: server.baseURL });
			const page = await ctx.newPage();
			await page.goto('/auth/login');
			await page.getByLabel('Username').fill(SEED.member.username);
			await page.getByLabel('Password').fill(SEED.password);
			await page.getByRole('button', { name: 'Sign in' }).click();
			await expect(page.getByLabel('Username')).toHaveCount(0, { timeout: 10_000 });
			await openNewExpense(page, SEED.companions.ein.id);
			await amount(page).fill('14');
			await category(page).selectOption('toys');
			const { buffer, ...file } = pngUpload('receipt.png');
			const large = Buffer.concat([buffer, Buffer.alloc(3 * 1024 * 1024)]);
			await page.locator('#expense-receipt').setInputFiles({ ...file, buffer: large });
			await page.getByRole('button', { name: 'Save expense' }).click();
			await expect(page.getByRole('alert')).toHaveText(
				'The file is too large to upload. Choose a smaller one and save again. What you entered is still here.'
			);
			await expect(amount(page)).toHaveValue('14');
			await page.locator('#expense-receipt').setInputFiles(pngUpload('receipt.png'));
			await saveExpense(page);
			await ctx.close();
		} finally {
			await server?.stop();
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	test('a refused Log again stays on the copy with everything typed', async ({ asMember, app }) => {
		const pet = `Copier ${Date.now()}`;
		try {
			const petId = await createCompanionViaUi(asMember, pet);
			const id = insertExpense(app, {
				companionId: petId,
				spentOn: `${monthsAgo(1)}-15`,
				category: 'toys',
				amountMinor: 1400
			});
			const formUrl = `/${petId}/spending/new?copy=${id}`;
			await asMember.goto(formUrl);
			await waitForHydration(asMember);
			await expect(amount(asMember)).toHaveValue('14.00');
			await asMember.locator('#expense-title').fill('Rope');
			await asMember.getByRole('button', { name: 'Split by category' }).click();
			await amount(asMember, 1).fill('1,234');
			await category(asMember, 1).selectOption('treats');
			const receipt = asMember.locator('#expense-receipt');
			await receipt.setInputFiles(pngUpload('receipt.png'));
			await asMember.getByRole('button', { name: 'Save expense' }).click();
			await expect(asMember.getByRole('alert')).toHaveText('Enter a valid cost.');
			expect(asMember.url()).toContain(formUrl);
			await expect(asMember.locator('#expense-title')).toHaveValue('Rope');
			await expect(amount(asMember)).toHaveValue('14.00');
			await expect(category(asMember)).toHaveValue('toys');
			await expect(amount(asMember, 1)).toHaveValue('1,234');
			await expect(category(asMember, 1)).toHaveValue('treats');
			await expect(receipt).toHaveValue(/receipt\.png$/);

			await amount(asMember, 1).fill('6');
			await saveExpense(asMember);
			await expect(asMember.getByTestId('expense-total')).toHaveText('$20.00');
			await expect(asMember.getByRole('link', { name: 'Receipt: Rope' })).toBeVisible();

			// Going back opens the copy again and saves nothing.
			await asMember.goBack();
			await expect(amount(asMember)).toHaveValue('14.00');
			expect(asMember.url()).toContain(formUrl);
			await asMember.goto(`/${petId}/spending?period=all`);
			await expect(entries(asMember)).toHaveCount(2);
		} finally {
			cleanup(app, { pets: [pet] });
		}
	});

	test('Add cost on a document lists it there and warns the next time', async ({
		asMember,
		app
	}) => {
		const stamp = Date.now();
		const pet = `Invoiced ${stamp}`;
		const file = `invoice-${stamp}.pdf`;
		try {
			const petId = await createCompanionViaUi(asMember, pet);
			await asMember.goto(`/${petId}/documents`);
			await waitForHydration(asMember);
			await asMember.locator('input[type="file"]').setInputFiles(pdfUpload(file));
			const row = asMember.getByRole('main').getByRole('listitem').filter({ hasText: file });
			const costs = row.getByRole('list', { name: 'Costs' });
			await expect(row).toBeVisible({ timeout: 15_000 });
			await expect(costs).toHaveCount(0);

			await row.getByRole('link', { name: `Add cost to ${file}` }).click();
			await expect(asMember.locator('#expense-title')).toHaveValue(file);
			await expect(asMember.locator('#expense-date')).toHaveValue(todayUTC());
			await expect(category(asMember)).toHaveValue('');
			await expect(asMember.getByText('Linked document')).toBeVisible();
			await expect(asMember.locator('#expense-receipt')).toHaveCount(0);
			const notice = asMember.getByTestId('already-recorded');
			await expect(notice).toHaveCount(0);
			await asMember.locator('#expense-title').fill('Checkup');
			await amount(asMember).fill('212');
			await category(asMember).selectOption('medical');
			const first = await saveExpense(asMember);
			await expect(asMember.getByRole('link', { name: file })).toBeVisible();
			await expect(asMember.getByText('Also recorded on the same document')).toHaveCount(0);

			await asMember.goto(`/${petId}/documents`);
			await waitForHydration(asMember);
			await expect(costs.getByRole('listitem')).toHaveCount(1);
			await expect(costs).toContainText('$212.00');
			await expect(costs.getByRole('link', { name: 'Checkup' })).toHaveAttribute('href', first);

			// The notice informs: it is no alert, outlives a refused save and doesn't block one.
			await row.getByRole('link', { name: `Add cost to ${file}` }).click();
			await expect(notice).toContainText('Already recorded:');
			await expect(notice).toContainText('$212.00');
			await expect(notice.getByRole('link', { name: 'Checkup' })).toHaveAttribute('href', first);
			await expect(asMember.getByRole('alert')).toHaveCount(0);
			await amount(asMember).fill('1,234');
			await category(asMember).selectOption('other');
			await asMember.getByRole('button', { name: 'Save expense' }).click();
			await expect(asMember.getByRole('alert')).toHaveText('Enter a valid cost.');
			await expect(notice).toBeVisible();
			await expect(asMember.getByText(file)).toBeVisible();
			await amount(asMember).fill('5');
			await saveExpense(asMember);
			const others = asMember.getByRole('list', {
				name: 'Also recorded on the same document or visit:'
			});
			await expect(others.getByRole('listitem')).toHaveCount(1);
			await expect(others.getByRole('link', { name: 'Checkup' })).toHaveAttribute('href', first);

			await asMember.goto(`/${petId}/documents`);
			await expect(costs.getByRole('listitem')).toHaveCount(2);
			archive(app, petId);
			await asMember.reload();
			await expect(costs.getByRole('listitem')).toHaveCount(2);
			await expect(asMember.getByRole('link', { name: /^Add cost/ })).toHaveCount(0);
		} finally {
			cleanup(app, { pets: [pet] });
		}
	});

	test('Add cost from a health event shows in its detail', async ({ asMember, app }) => {
		const stamp = Date.now();
		const pet = `Patient ${stamp}`;
		const visit = `Checkup ${stamp}`;
		try {
			const petId = await createCompanionViaUi(asMember, pet);
			const eventId = `e2e-visit-${stamp}`;
			const day = `${monthsAgo(1)}-15`;
			const sqlite = openDb(app);
			try {
				sqlite
					.prepare(
						`INSERT INTO health_events (id, companion_id, type, title, occurred_at)
						 VALUES (?, ?, 'vet_visit', ?, ?)`
					)
					.run(eventId, petId, visit, Date.parse(`${day}T12:00:00Z`) / 1000);
			} finally {
				sqlite.close();
			}

			const detail = asMember.getByRole('dialog', { name: visit });
			const costs = detail.getByRole('list', { name: 'Costs' });
			await asMember.goto(`/${petId}/health?detailHealth=${eventId}`);
			await waitForHydration(asMember);
			await expect(costs).toHaveCount(0);
			await detail.getByRole('link', { name: 'Add cost' }).click();
			await expect(asMember.locator('#expense-title')).toHaveValue(visit);
			await expect(asMember.locator('#expense-date')).toHaveValue(day);
			await expect(category(asMember)).toHaveValue('medical');
			await expect(asMember.getByText('Linked health event')).toBeVisible();
			await amount(asMember).fill('212');
			const path = await saveExpense(asMember);

			await asMember.goto(`/${petId}/health?detailHealth=${eventId}`);
			await expect(costs).toContainText('$212.00');
			await expect(costs.getByRole('link', { name: visit })).toHaveAttribute('href', path);

			// With its link gone, the event's place is taken by the note.
			await asMember.goto(`${path}/edit`);
			await waitForHydration(asMember);
			await asMember.getByRole('button', { name: 'Remove link' }).click();
			await expect(asMember.getByText('Linked health event')).toHaveCount(0);
			await expect(asMember.locator('#expense-note')).toBeFocused();

			archive(app, petId);
			await asMember.goto(`/${petId}/health?detailHealth=${eventId}`);
			await expect(costs).toContainText('$212.00');
			await expect(detail.getByRole('link', { name: 'Add cost' })).toHaveCount(0);
		} finally {
			cleanup(app, { pets: [pet] });
		}
	});

	test('quick add opens the expense form @mobile', async ({ asMember }, testInfo) => {
		test.skip(testInfo.project.name !== 'mobile', 'mobile only');
		await asMember.goto(`/${SEED.companions.ein.id}`);
		await waitForHydration(asMember);
		await asMember.getByRole('button', { name: 'Quick add', exact: true }).click();
		await asMember.getByRole('link', { name: 'Add expense' }).click();
		await expect(asMember).toHaveURL(new RegExp(`/${SEED.companions.ein.id}/spending/new$`));
		await expect(amount(asMember)).toBeVisible();
	});

	test('quick add after a failed save starts over @mobile', async ({ asMember }, testInfo) => {
		test.skip(testInfo.project.name !== 'mobile', 'mobile only');
		const alert = asMember.getByRole('alert');
		const quickAdd = async () => {
			await asMember.getByRole('button', { name: 'Quick add', exact: true }).click();
			await asMember.getByRole('link', { name: 'Add expense' }).click();
		};
		await openNewExpense(asMember, SEED.companions.ein.id);

		// Refused by the server, then never answered.
		for (const answered of [true, false]) {
			await asMember.locator('#expense-title').fill('Rope');
			await amount(asMember).fill(answered ? '1,234' : '14');
			await category(asMember).selectOption('toys');
			if (!answered) await asMember.route(/\?\/create$/, (route) => route.abort());
			await asMember.getByRole('button', { name: 'Save expense' }).click();
			await expect(alert).toBeVisible();
			await quickAdd();
			await expect(alert).toHaveCount(0);
			await expect(asMember.locator('#expense-title')).toHaveValue('');
			await expect(amount(asMember)).toHaveValue('');
		}

		// Without a failed save, what was typed stays.
		await amount(asMember).fill('20');
		await quickAdd();
		await expect(asMember.getByRole('link', { name: 'Add expense' })).toHaveCount(0);
		await expect(amount(asMember)).toHaveValue('20');
	});
});
