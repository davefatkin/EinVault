import Database from 'better-sqlite3';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect, type AppWorker } from '../lib/fixtures';
import { SEED } from '../lib/seed';
import { pngUpload } from '../lib/files';
import { waitForHydration } from '../lib/hydration';
import { createCompanionViaUi, deleteCompanionByName } from '../lib/companions';

const EIN = SEED.companions.ein.id;
const EDWARD = SEED.companions.edward.id;
const BASE = `/${EIN}/supplies`;

/** Remove what a test created even when it failed halfway, receipts included. */
function cleanup(app: AppWorker, name: string) {
	const sqlite = new Database(path.join(app.dataDir, 'einvault.db'));
	try {
		sqlite.pragma('foreign_keys = ON');
		sqlite.prepare('DELETE FROM medications WHERE name = ?').run(`${name} med`);
		sqlite.prepare('DELETE FROM supplies WHERE name = ?').run(name);
		// Deleting a supply in the app keeps its costs as expenses.
		sqlite.prepare('DELETE FROM expenses WHERE title = ?').run(name);
		sqlite.prepare('DELETE FROM documents WHERE title = ?').run(`Receipt: ${name}`);
	} finally {
		sqlite.close();
	}
}

/** Puts the household currency back to USD straight in the worker's DB. */
function resetCurrency(app: AppWorker) {
	const sqlite = new Database(path.join(app.dataDir, 'einvault.db'));
	try {
		sqlite.prepare("UPDATE app_settings SET currency = 'USD'").run();
	} finally {
		sqlite.close();
	}
}

/** Changes the household currency on the admin page, which also clears the server's settings cache. */
async function setCurrency(admin: Page, code: string) {
	await admin.goto('/admin/users');
	await waitForHydration(admin);
	await admin.locator('select#currency').selectOption(code);
	await expect(admin.getByText('Saved')).toBeVisible({ timeout: 8_000 });
}

/** Opens the add form from the list and fills what both kinds share. */
async function startSupply(page: Page, name: string, base = BASE) {
	await page.goto(base);
	await waitForHydration(page);
	await page.getByRole('link', { name: 'Add supply' }).first().click();
	await expect(page).toHaveURL(new RegExp(`${base}/new$`));
	await waitForHydration(page);
	await page.locator('#supply-name').fill(name);
}

async function save(page: Page) {
	await page.getByRole('button', { name: 'Save supply' }).click();
	await expect(page).toHaveURL(new RegExp(`/supplies/(?!new$)[^/]+$`), { timeout: 8_000 });
	await waitForHydration(page);
}

test.describe('supplies (owner)', () => {
	test('count, buy with a receipt, correct and delete a supply', async ({ asMember, app }) => {
		const name = `Test tablets ${Date.now()}`;
		try {
			await startSupply(asMember, name);
			await asMember.locator('#supply-unit').fill('tablets');
			await asMember.locator('#supply-startingQuantity').fill('30');
			await save(asMember);
			const detailUrl = asMember.url();
			await expect(asMember.getByRole('heading', { name, level: 1 })).toBeVisible();
			// Stock but no dose reminder yet, so there is no run-out date to show.
			await expect(
				asMember.getByText(
					'Add a repeating dose reminder to a medication that uses this supply to see when it runs out.'
				)
			).toBeVisible();

			await asMember.goto(BASE);
			const row = asMember.getByRole('listitem').filter({ hasText: name });
			await expect(row.getByText('30 tablets left')).toBeVisible();

			// A purchase with a cost and a receipt adds to the count.
			await asMember.goto(detailUrl);
			await waitForHydration(asMember);
			await asMember.getByRole('button', { name: 'Log purchase' }).click();
			const dialog = asMember.getByRole('dialog');
			await dialog.locator('#purchase-quantity').fill('10');
			await dialog.locator('#purchase-cost').fill('12.50');
			await dialog.locator('#purchase-receipt').setInputFiles(pngUpload('receipt.png'));
			await dialog.getByRole('button', { name: 'Save purchase' }).click();
			await expect(dialog).toHaveCount(0, { timeout: 8_000 });
			await expect(asMember.getByText('40 tablets left').first()).toBeVisible();

			const history = asMember.getByRole('region', { name: 'History' });
			const bought = history.getByRole('listitem').filter({ hasText: '$12.50' });
			await expect(bought).toHaveCount(1);
			const receipt = bought.getByRole('link', { name: 'Receipt' });
			const href = await receipt.getAttribute('href');
			expect(href).toMatch(new RegExp(`^/api/documents/${EIN}/`));
			const res = await asMember.request.get(href!);
			expect(res.status()).toBe(200);
			expect(res.headers()['content-type']).toContain('image/png');

			await asMember.goto(`/${EIN}/documents`);
			await expect(asMember.getByText(`Receipt: ${name}`)).toBeVisible();

			// Correct count writes a correction to the history.
			await asMember.goto(detailUrl);
			await waitForHydration(asMember);
			await asMember.getByRole('button', { name: 'Correct count' }).click();
			const correct = asMember.getByRole('dialog');
			await correct.locator('#correct-actual').fill('35');
			await correct.getByRole('button', { name: 'Save count' }).click();
			await expect(correct).toHaveCount(0, { timeout: 8_000 });
			await expect(asMember.getByText('35 tablets left').first()).toBeVisible();
			await expect(history.getByText('Count corrected')).toBeVisible();

			// Deleting the purchase takes its 10 back off; the receipt stays.
			await history
				.getByRole('listitem')
				.filter({ hasText: '$12.50' })
				.getByRole('button', { name: 'Delete from history' })
				.click();
			await asMember.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
			await expect(asMember.getByText('25 tablets left').first()).toBeVisible({ timeout: 8_000 });
			await expect(history.getByText('$12.50')).toHaveCount(0);
			await asMember.goto(`/${EIN}/documents`);
			await expect(asMember.getByText(`Receipt: ${name}`)).toBeVisible();

			// Delete asks first, then returns to the list.
			await asMember.goto(detailUrl);
			await waitForHydration(asMember);
			await asMember.getByRole('button', { name: 'Delete', exact: true }).click();
			const confirm = asMember.getByRole('dialog');
			await expect(confirm).toContainText(name);
			await confirm.getByRole('button', { name: 'Delete' }).click();
			await expect(asMember).toHaveURL(new RegExp(`${BASE}$`), { timeout: 8_000 });
			await expect(asMember.getByText(name)).toHaveCount(0);
		} finally {
			cleanup(app, name);
		}
	});

	test('a new supply saves its starting stock with a cost and receipt', async ({
		asMember,
		app
	}) => {
		const name = `e2e-first-${Date.now()}`;
		try {
			await startSupply(asMember, name);
			await asMember.locator('#supply-unit').fill('tablets');
			// A cost needs a starting count to go on.
			await asMember.locator('#supply-cost').fill('18.75');
			await asMember.getByRole('button', { name: 'Save supply' }).click();
			await expect(
				asMember.getByText('Enter a starting count above 0 to save the purchase details.')
			).toBeVisible();
			await expect(asMember.locator('#supply-cost')).toHaveValue('18.75');

			await asMember.locator('#supply-startingQuantity').fill('12');
			await asMember.locator('#supply-merchant').fill('Ganymede Pet Supply');
			await asMember.locator('#supply-productRef').fill('GPS-4471');
			await asMember.locator('#supply-receipt').setInputFiles(pngUpload('receipt.png'));
			await save(asMember);
			await expect(asMember.getByText('12 tablets left').first()).toBeVisible();

			const history = asMember.getByRole('region', { name: 'History' });
			const bought = history.getByRole('listitem').filter({ hasText: '$18.75' });
			await expect(bought).toHaveCount(1);
			await expect(bought.getByRole('link', { name: 'Receipt' })).toBeVisible();
			await expect(bought).toContainText('Ganymede Pet Supply · Ref. GPS-4471');
			await asMember.goto(`/${EIN}/documents`);
			await expect(asMember.getByText(`Receipt: ${name}`)).toBeVisible();
			// The receipt links back to the supply it came from.
			await waitForHydration(asMember);
			const costs = asMember.getByRole('list', { name: 'Costs' });
			const cost = costs.getByRole('listitem').filter({ hasText: name });
			await expect(cost).toContainText('$18.75');
			await expect(cost).toContainText('from Supplies');
			await cost.getByRole('link', { name }).click();
			await expect(asMember).toHaveURL(new RegExp(`${BASE}/(?!new$)[^/]+$`), { timeout: 8_000 });
			await expect(asMember.getByRole('heading', { name })).toBeVisible();
		} finally {
			cleanup(app, name);
		}
	});

	test('a receipt for a purchase without a cost leads back to its supply', async ({
		asMember,
		app
	}) => {
		const name = `e2e-free-${Date.now()}`;
		try {
			await startSupply(asMember, name);
			await asMember.locator('#supply-startingQuantity').fill('12');
			await asMember.locator('#supply-receipt').setInputFiles(pngUpload('receipt.png'));
			await save(asMember);
			const detailUrl = asMember.url();
			await asMember.goto(`/${EIN}/documents`);
			await waitForHydration(asMember);
			const row = asMember.getByRole('main').getByRole('listitem').filter({ hasText: name });
			await expect(row).toContainText(`Receipt: ${name}`);
			await expect(row.getByRole('list', { name: 'Costs' })).toHaveCount(0);
			await row.getByRole('link', { name: `From the ${name} purchase` }).click();
			await expect(asMember).toHaveURL(detailUrl);
			await expect(asMember.getByRole('heading', { name })).toBeVisible();
		} finally {
			cleanup(app, name);
		}
	});

	test('a spending category is chosen on create and changed on edit', async ({ asMember, app }) => {
		const name = `e2e-category-${Date.now()}`;
		try {
			await startSupply(asMember, name);
			const category = asMember.locator('#supply-category');
			await expect(category).toHaveValue('other');
			await category.selectOption({ label: 'Food' });
			await save(asMember);
			const detailUrl = asMember.url();

			await asMember.goto(`${detailUrl}/edit`);
			await waitForHydration(asMember);
			await expect(category).toHaveValue('food');
			await category.selectOption({ label: 'Medical' });
			await asMember.getByRole('button', { name: 'Save supply' }).click();
			await expect(asMember).toHaveURL(detailUrl, { timeout: 8_000 });

			await asMember.goto(`${detailUrl}/edit`);
			await asMember.reload();
			await expect(category).toHaveValue('medical');
		} finally {
			cleanup(app, name);
		}
	});

	test('a supply that lasts about 30 days from today', async ({ asMember, app }) => {
		const name = `e2e-food-${Date.now()}`;
		try {
			await startSupply(asMember, name);
			await asMember.locator('#supply-kind-duration').check();
			await asMember.locator('#supply-lastsDays').fill('30');
			// Today as the server sees it: the field's max.
			const first = asMember.locator('#supply-firstPurchaseDate');
			await first.fill((await first.getAttribute('max'))!);
			await save(asMember);
			await expect(asMember.getByText('about 4 weeks left').first()).toBeVisible();

			await asMember.goto(BASE);
			const row = asMember.getByRole('listitem').filter({ hasText: name });
			await expect(row.getByText('about 4 weeks left')).toBeVisible();
		} finally {
			cleanup(app, name);
		}
	});

	test('a duration supply stacks units', async ({ asMember, app }) => {
		const name = `e2e-stack-${Date.now()}`;
		try {
			await startSupply(asMember, name);
			await asMember.locator('#supply-kind-duration').check();
			await asMember.locator('#supply-lastsDays').fill('11');
			const first = asMember.locator('#supply-firstPurchaseDate');
			const today = (await first.getAttribute('max'))!;
			await first.fill(today);
			await asMember.locator('#supply-firstPurchaseUnits').fill('2');
			await save(asMember);
			await expect(asMember.getByText('About 2 left', { exact: true })).toBeVisible();
			await expect(asMember.getByText('about 3 weeks left').first()).toBeVisible();

			await asMember.getByRole('button', { name: 'Log purchase' }).click();
			await expect(asMember.getByRole('checkbox', { name: "Add to what's left" })).toBeVisible();
			await asMember.locator('#purchase-units').fill('1');
			await asMember.getByRole('button', { name: 'Save purchase' }).click();
			await expect(asMember.getByText('About 3 left', { exact: true })).toBeVisible();

			const history = asMember.getByRole('region', { name: 'History' });
			await expect(history.getByText('×2')).toBeVisible();
			const lastBought = new Intl.DateTimeFormat('en-US', {
				dateStyle: 'medium',
				timeZone: 'UTC'
			}).format(new Date(`${today}T00:00:00Z`));
			await expect(asMember.getByText(`Last bought ${lastBought}`)).toBeVisible();
		} finally {
			cleanup(app, name);
		}
	});

	test('a shared supply shows on both pets', async ({ asMember, app }) => {
		const name = `e2e-shared-${Date.now()}`;
		try {
			await startSupply(asMember, name);
			await asMember.getByRole('checkbox', { name: 'Edward' }).check();
			await asMember.locator('#supply-startingQuantity').fill('5');
			await save(asMember);

			await asMember.goto(`/${EDWARD}/supplies`);
			const row = asMember.getByRole('listitem').filter({ hasText: name });
			await expect(row.getByText('Shared with Ein')).toBeVisible();
			await asMember.goto(BASE);
			await expect(
				asMember.getByRole('listitem').filter({ hasText: name }).getByText('Shared with Edward')
			).toBeVisible();

			// Editing from Edward's page and unchecking Edward lands under Ein.
			await asMember.goto(`/${EDWARD}/supplies`);
			await asMember.getByRole('link', { name }).click();
			await waitForHydration(asMember);
			await asMember.getByRole('link', { name: 'Edit', exact: true }).click();
			await expect(asMember).toHaveURL(/\/edit$/);
			await waitForHydration(asMember);
			await expect(asMember.locator('#supply-name')).toHaveValue(name);
			await asMember.getByRole('checkbox', { name: 'Edward' }).uncheck();
			await asMember.getByRole('button', { name: 'Save supply' }).click();
			await expect(asMember).toHaveURL(new RegExp(`${BASE}/[^/]+$`), { timeout: 8_000 });
			await asMember.goto(`/${EDWARD}/supplies`);
			await expect(asMember.getByText(name)).toHaveCount(0);
		} finally {
			cleanup(app, name);
		}
	});

	test('sidebar links to Supplies', async ({ asMember }, testInfo) => {
		test.skip(testInfo.project.name === 'mobile', 'the sidebar is desktop-only');
		await asMember.goto(`/${EIN}`);
		await asMember.getByRole('link', { name: 'Supplies', exact: true }).click();
		await expect(asMember).toHaveURL(new RegExp(`${BASE}$`));
		await expect(asMember.getByRole('heading', { name: 'Supplies', level: 1 })).toBeVisible();
	});
});

/** Adds a counted supply of `quantity` tablets (optionally warning at `lowAt`) and returns its URL. */
async function addCountedSupply(
	page: Page,
	name: string,
	quantity: number,
	lowAt?: number,
	base = BASE
) {
	await startSupply(page, name, base);
	await page.locator('#supply-unit').fill('tablets');
	await page.locator('#supply-startingQuantity').fill(String(quantity));
	if (lowAt !== undefined) await page.locator('#supply-lowStockAt').fill(String(lowAt));
	await save(page);
	return page.url();
}

test.describe('medications and supplies', () => {
	test('doses subtract from a linked supply, for members and caretakers', async ({
		asMember,
		asCaretaker,
		app
	}) => {
		const name = `e2e-linked-${Date.now()}`;
		const medName = `${name} med`;
		try {
			const supplyUrl = await addCountedSupply(asMember, name, 10);

			await asMember.goto(`/${EIN}/medications`);
			await waitForHydration(asMember);
			await asMember.getByRole('button', { name: 'Add medication' }).first().click();
			await asMember.getByLabel('Name').fill(medName);
			// Units per dose shows only once a supply is chosen.
			await expect(asMember.locator('#med-doseUnits')).toHaveCount(0);
			await asMember.locator('#med-supplyId').selectOption({ label: name });
			await expect(asMember.locator('#med-doseUnits')).toHaveValue('1');
			await expect(asMember.getByRole('link', { name: 'New supply' })).toHaveAttribute(
				'href',
				`${BASE}/new`
			);
			await asMember.getByRole('button', { name: 'Save medication' }).click();
			await expect(asMember.getByRole('button', { name: 'Save medication' })).toHaveCount(0, {
				timeout: 8_000
			});

			await asMember.getByRole('link', { name: medName }).click();
			await expect(asMember).toHaveURL(new RegExp(`/${EIN}/medications/[^/?]+$`));
			const detailUrl = asMember.url();
			await waitForHydration(asMember);
			const stock = asMember.getByTestId('medication-stock');
			await expect(stock).toContainText('10 tablets left');

			// Given takes one; removing that dose gives it back.
			await asMember.getByRole('button', { name: 'Given' }).click();
			await expect(stock).toContainText('9 tablets left', { timeout: 8_000 });
			await asMember
				.getByRole('region', { name: 'Dose history' })
				.getByRole('button', { name: 'Remove this dose' })
				.click();
			await asMember
				.getByRole('dialog')
				.getByRole('button', { name: 'Remove', exact: true })
				.click();
			await expect(stock).toContainText('10 tablets left', { timeout: 8_000 });

			// A caretaker on shift taps Given: it subtracts, and they see no supply.
			await asCaretaker.goto(`/care/${EIN}`);
			await waitForHydration(asCaretaker);
			const card = asCaretaker.getByTestId('care-medications');
			const row = card.getByRole('listitem').filter({ hasText: medName });
			await expect(row).toBeVisible({ timeout: 8_000 });
			await expect(row.getByTestId('medication-stock')).toHaveCount(0);
			await expect(row).not.toContainText('tablets');
			await row.getByRole('button', { name: 'Given' }).click();
			await expect(asCaretaker.getByText(`${medName} given`).first()).toBeVisible({
				timeout: 8_000
			});

			await asMember.goto(detailUrl);
			await waitForHydration(asMember);
			await expect(asMember.getByTestId('medication-stock')).toContainText('9 tablets left');

			// Edit keeps the link and units.
			await asMember.getByRole('link', { name: 'Edit', exact: true }).first().click();
			await waitForHydration(asMember);
			await expect(asMember.locator('#med-supplyId')).toHaveValue(/.+/);
			await expect(asMember.locator('#med-doseUnits')).toHaveValue('1');
			await asMember.locator('#med-doseUnits').fill('0.5');
			await asMember.getByRole('button', { name: 'Save medication' }).click();
			await expect(asMember).toHaveURL(detailUrl, { timeout: 8_000 });
			// The caretaker's dose covers today, so this one asks first.
			await asMember.getByRole('button', { name: /^Given/ }).click();
			await asMember.getByRole('dialog').getByRole('button', { name: 'Log another dose' }).click();
			await expect(asMember.getByTestId('medication-stock')).toContainText('8.5 tablets left', {
				timeout: 8_000
			});

			// The supply lists the medication drawing from it, marked once it ends.
			await asMember.goto(supplyUrl);
			const using = asMember.getByRole('region', { name: 'Medications using this supply' });
			const usedBy = using.getByRole('listitem').filter({ hasText: medName });
			await expect(usedBy.getByRole('link', { name: medName })).toHaveAttribute(
				'href',
				new URL(detailUrl).pathname
			);
			await expect(usedBy.getByText('Ended', { exact: true })).toHaveCount(0);
			const sqlite = new Database(path.join(app.dataDir, 'einvault.db'));
			try {
				sqlite
					.prepare("UPDATE medications SET ended_on = '2020-01-01' WHERE name = ?")
					.run(medName);
			} finally {
				sqlite.close();
			}
			await asMember.reload();
			await expect(usedBy.getByText('Ended', { exact: true })).toBeVisible();
		} finally {
			cleanup(app, name);
		}
	});

	test('the dashboard shows a Supplies card for supplies that need attention, or a prompt for none', async ({
		asMember,
		app
	}) => {
		const name = `e2e-dash-${Date.now()}`;
		const petName = `e2e-dash-pet-${Date.now()}`;
		const empty = asMember.getByTestId('dashboard-supplies-empty');
		try {
			// A fresh companion, so the zero-state prompt never depends on what other specs left on Ein.
			const comp = await createCompanionViaUi(asMember, petName);
			const base = `/${comp}/supplies`;
			// None at all: a quiet prompt to add the first one.
			await asMember.goto(`/${comp}`);
			await expect(empty.getByRole('link', { name: 'Add supply' })).toHaveAttribute(
				'href',
				`${base}/new`
			);

			// One that needs nothing: no card and no prompt.
			await addCountedSupply(asMember, name, 30, undefined, base);
			await asMember.goto(`/${comp}`);
			await waitForHydration(asMember);
			await expect(asMember.getByTestId('dashboard-supplies')).toHaveCount(0);
			await expect(empty).toHaveCount(0);

			// Down to its low-stock count: the card appears with the row.
			await asMember.goto(base);
			await asMember.getByRole('link', { name }).click();
			await waitForHydration(asMember);
			await asMember.getByRole('link', { name: 'Edit', exact: true }).click();
			await waitForHydration(asMember);
			await asMember.locator('#supply-lowStockAt').fill('30');
			await asMember.getByRole('button', { name: 'Save supply' }).click();
			await expect(asMember).toHaveURL(new RegExp(`${base}/(?!new$)[^/]+$`), { timeout: 8_000 });

			await asMember.goto(`/${comp}`);
			const card = asMember.getByTestId('dashboard-supplies');
			await expect(card).toBeVisible();
			await expect(card.getByRole('link', { name })).toBeVisible();
			await expect(card.getByText('Running low')).toBeVisible();
			await expect(card.getByText('30 tablets left')).toBeVisible();
			await card.getByRole('link', { name: 'View All' }).click();
			await expect(asMember).toHaveURL(new RegExp(`${base}$`));
		} finally {
			cleanup(app, name);
			deleteCompanionByName(app.dataDir, petName);
		}
	});
});

test.describe('purchase details', () => {
	const STORE = 'Ganymede Pet Supply';
	const REF = 'GPS-4471';

	test('a purchase keeps its store and reference, and the next one starts with them', async ({
		asMember,
		app
	}) => {
		const name = `e2e-store-${Date.now()}`;
		try {
			await addCountedSupply(asMember, name, 5);
			const logPurchase = asMember.getByRole('button', { name: 'Log purchase' });
			const dialog = asMember.getByRole('dialog');
			await logPurchase.click();
			await expect(dialog.locator('#purchase-date')).toBeFocused();
			await expect(dialog.getByLabel('Store')).toHaveValue('');
			await dialog.locator('#purchase-quantity').fill('14');
			await dialog.locator('#purchase-cost').fill('24');
			await dialog.getByLabel('Store').fill(STORE);
			await dialog.getByLabel('Product reference').fill(REF);
			await dialog.getByRole('button', { name: 'Save purchase' }).click();
			await expect(dialog).toHaveCount(0, { timeout: 8_000 });

			const history = asMember.getByRole('region', { name: 'History' });
			const bought = history.getByRole('listitem').filter({ hasText: '$24.00' });
			await expect(bought).toContainText(`${STORE} · Ref. ${REF}`);
			// The starting stock had neither, so it has no such line.
			const first = history.getByRole('listitem').filter({ hasText: '+5 tablets' });
			await expect(first).toHaveCount(1);
			await expect(first).not.toContainText('Ref.');

			await logPurchase.click();
			await expect(dialog.locator('#purchase-merchant')).toHaveValue(STORE);
			await expect(dialog.locator('#purchase-productRef')).toHaveValue(REF);
			await expect(dialog.locator(`#purchase-merchants option[value="${STORE}"]`)).toHaveCount(1);

			await asMember.goto(`/${EIN}/spending`);
			const entry = asMember
				.getByRole('region', { name: 'Entries' })
				.getByRole('listitem')
				.filter({ hasText: name });
			await expect(entry).toContainText(STORE);
			await expect(entry).not.toContainText(REF);
			await asMember.goto(`/${EIN}/spending/new`);
			await expect(asMember.locator(`#expense-merchants option[value="${STORE}"]`)).toHaveCount(1);
		} finally {
			cleanup(app, name);
		}
	});

	test('a purchase that gets no answer stays open', async ({ asMember, app }) => {
		const name = `e2e-offline-${Date.now()}`;
		const purchaseUrl = /\?\/purchase$/;
		try {
			await addCountedSupply(asMember, name, 5);
			await asMember.getByRole('button', { name: 'Log purchase' }).click();
			const dialog = asMember.getByRole('dialog');
			const date = dialog.locator('#purchase-date');
			const today = await date.inputValue();
			const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000)
				.toISOString()
				.slice(0, 10);
			const typed = {
				date: yesterday,
				quantity: '10',
				cost: '24',
				expiresOn: '2030-01-31',
				merchant: STORE,
				productRef: REF,
				note: 'Left at the front desk'
			};
			for (const [field, value] of Object.entries(typed))
				await dialog.locator(`#purchase-${field}`).fill(value);
			const receipt = dialog.locator('#purchase-receipt');
			await receipt.setInputFiles(pngUpload('receipt.png'));

			await asMember.route(purchaseUrl, (route) => route.abort());
			const save = dialog.getByRole('button', { name: 'Save purchase' });
			await save.click();
			const alert = dialog.getByRole('alert');
			await expect(alert).toHaveText(
				"Couldn't confirm the save. What you entered is still here, but check this supply's history in another tab before trying again, in case it went through."
			);
			await expect(alert).toBeInViewport();
			for (const [field, value] of Object.entries(typed))
				await expect(dialog.locator(`#purchase-${field}`)).toHaveValue(value);
			await expect(receipt).toHaveValue(/receipt\.png$/);

			await asMember.unroute(purchaseUrl);
			await save.click();
			await expect(dialog).toHaveCount(0, { timeout: 8_000 });
			await expect(asMember.getByText('15 tablets left').first()).toBeVisible();
			const bought = asMember
				.getByRole('region', { name: 'History' })
				.getByRole('listitem')
				.filter({ hasText: '$24.00' });
			await expect(bought).toHaveCount(1);
			await expect(bought.getByRole('link', { name: 'Receipt' })).toBeVisible();
		} finally {
			cleanup(app, name);
		}
	});

	test('a refused purchase keeps what was typed', async ({ asAdmin, asMember, app }) => {
		const name = `e2e-refused-${Date.now()}`;
		try {
			await startSupply(asMember, name);
			await asMember.locator('#supply-unit').fill('tablets');
			await asMember.locator('#supply-startingQuantity').fill('5');
			await asMember.locator('#supply-merchant').fill(STORE);
			await asMember.locator('#supply-productRef').fill(REF);
			await asMember.getByRole('checkbox', { name: 'Edward' }).check();
			await save(asMember);

			await asMember.getByRole('button', { name: 'Log purchase' }).click();
			const dialog = asMember.getByRole('dialog');
			const cost = dialog.locator('#purchase-cost');
			const receipt = dialog.locator('#purchase-receipt');
			const receiptPet = dialog.locator('#purchase-receiptCompanionId');
			await expect(dialog.locator('#purchase-merchant')).toHaveValue(STORE);
			// The reference stays as it was filled in; the rest is typed.
			const typed = {
				quantity: '10',
				cost: '24',
				expiresOn: '2030-01-31',
				merchant: 'Callisto Vet Shop',
				note: 'Left at the front desk'
			};
			for (const [field, value] of Object.entries(typed))
				await dialog.locator(`#purchase-${field}`).fill(value);
			await receipt.setInputFiles(pngUpload('receipt.png'));
			await receiptPet.selectOption({ label: 'Edward' });

			// Meanwhile the currency changes, and so does the purchase the prefill came from.
			await setCurrency(asAdmin, 'EUR');
			const sqlite = new Database(path.join(app.dataDir, 'einvault.db'));
			try {
				const changed = sqlite
					.prepare(
						`UPDATE supply_events SET merchant = 'Elsewhere', product_ref = 'ELSE-1'
						 WHERE supply_id = (SELECT id FROM supplies WHERE name = ?)`
					)
					.run(name);
				expect(changed.changes).toBe(1);
			} finally {
				sqlite.close();
			}

			await dialog.getByRole('button', { name: 'Save purchase' }).click();
			await expect(dialog.getByRole('alert')).toHaveText(
				'The household currency changed while this form was open. Check the amounts and save again.'
			);
			await expect(dialog.getByText('Cost (EUR)', { exact: true })).toBeVisible();
			// The page behind did refresh, and shows no second message.
			await expect(asMember.getByText('Elsewhere · Ref. ELSE-1')).toBeVisible();
			await expect(asMember.getByRole('alert')).toHaveCount(1);
			for (const [field, value] of Object.entries(typed))
				await expect(dialog.locator(`#purchase-${field}`)).toHaveValue(value);
			await expect(dialog.locator('#purchase-productRef')).toHaveValue(REF);
			await expect(receipt).toHaveValue(/receipt\.png$/);
			await expect(receiptPet).toHaveValue(EDWARD);

			await cost.fill('22');
			await dialog.getByRole('button', { name: 'Save purchase' }).click();
			await expect(dialog).toHaveCount(0, { timeout: 8_000 });
			await expect(asMember.getByText('15 tablets left').first()).toBeVisible();
			const bought = asMember
				.getByRole('region', { name: 'History' })
				.getByRole('listitem')
				.filter({ hasText: '€22.00' });
			await expect(bought).toContainText(`Callisto Vet Shop · Ref. ${REF}`);
		} finally {
			cleanup(app, name);
			await setCurrency(asAdmin, 'USD').catch(() => resetCurrency(app));
		}
	});

	test('a purchase for a supply deleted meanwhile keeps what was typed', async ({
		asMember,
		app
	}) => {
		const name = `e2e-gone-${Date.now()}`;
		try {
			await addCountedSupply(asMember, name, 5);
			await asMember.getByRole('button', { name: 'Log purchase' }).click();
			const dialog = asMember.getByRole('dialog');
			const typed = {
				quantity: '10',
				cost: '24',
				merchant: STORE,
				productRef: REF,
				note: 'Left at the front desk'
			};
			for (const [field, value] of Object.entries(typed))
				await dialog.locator(`#purchase-${field}`).fill(value);
			const receipt = dialog.locator('#purchase-receipt');
			await receipt.setInputFiles(pngUpload('receipt.png'));

			cleanup(app, name);
			const save = dialog.getByRole('button', { name: 'Save purchase' });
			await save.click();
			await expect(dialog.getByRole('alert')).toHaveText('Supply not found.');
			// Enabled again: the save is over, and nothing after it closed the dialog.
			await expect(save).toBeEnabled();
			for (const [field, value] of Object.entries(typed))
				await expect(dialog.locator(`#purchase-${field}`)).toHaveValue(value);
			await expect(receipt).toHaveValue(/receipt\.png$/);
		} finally {
			cleanup(app, name);
		}
	});
});

test('the admin currency setting changes what new purchases show', async ({
	asAdmin,
	asMember,
	app
}) => {
	const name = `e2e-currency-${Date.now()}`;
	try {
		await setCurrency(asAdmin, 'EUR');
		await asAdmin.reload();
		await expect(asAdmin.locator('select#currency')).toHaveValue('EUR');
		await expect(asAdmin.locator('select#currency option[value="CZK"]')).toHaveCount(1);
		await expect(asAdmin.locator('select#currency option[value="INR"]')).toHaveCount(1);

		const detailUrl = await addCountedSupply(asMember, name, 5);
		await asMember.goto(detailUrl);
		await waitForHydration(asMember);
		await asMember.getByRole('button', { name: 'Log purchase' }).click();
		const dialog = asMember.getByRole('dialog');
		await dialog.locator('#purchase-quantity').fill('1');
		await dialog.locator('#purchase-cost').fill('7.50');
		await dialog.getByRole('button', { name: 'Save purchase' }).click();
		await expect(dialog).toHaveCount(0, { timeout: 8_000 });
		const history = asMember.getByRole('region', { name: 'History' });
		await expect(history.getByText('€7.50')).toBeVisible();

		// Switching currencies affects new purchases only, not historical ones.
		await setCurrency(asAdmin, 'CNY');
		await asAdmin.reload();
		await expect(asAdmin.locator('select#currency')).toHaveValue('CNY');

		await asMember.reload();
		await waitForHydration(asMember);
		await asMember.getByRole('button', { name: 'Log purchase' }).click();
		await expect(dialog.getByText('Cost (CNY)', { exact: true })).toBeVisible();
		await dialog.locator('#purchase-quantity').fill('1');
		await dialog.locator('#purchase-cost').fill('128.50');
		await dialog.getByRole('button', { name: 'Save purchase' }).click();
		await expect(dialog).toHaveCount(0, { timeout: 8_000 });
		await expect(history.getByText('CN¥128.50')).toBeVisible();
		await expect(history.getByText('€7.50')).toBeVisible();
	} finally {
		cleanup(app, name);
		// The admin session and DB are shared per worker; other specs assert "$".
		// The UI resets the server's settings cache; if the page is what broke,
		// write the DB instead so this never hides the real failure.
		await setCurrency(asAdmin, 'USD').catch(() => resetCurrency(app));
	}
});

test('caretakers cannot reach supplies', async ({ asCaretaker }) => {
	await asCaretaker.goto(BASE);
	await expect(asCaretaker).toHaveURL(/\/care(\/|$)/);
	await expect(asCaretaker).not.toHaveURL(/supplies/);
});
