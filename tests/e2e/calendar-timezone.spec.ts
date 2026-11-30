import { test as base, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { createSeededDb, SEED } from '../lib/seed';
import { startAppServer, type AppServer } from '../lib/app-server';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');

// Boots a dedicated server without TZ so we can assert the settings warning and
// that the rest of the app still renders. Logs in via the form since env-variant
// servers can't use the shared cached storageState.
const test = base.extend<{ server: AppServer }>({
	// eslint-disable-next-line no-empty-pattern
	server: async ({}, use, testInfo) => {
		const dir = path.join(
			REPO_ROOT,
			'.test-data',
			`calfeed-notz-${testInfo.workerIndex}-${testInfo.testId}`
		);
		const dbPath = createSeededDb(dir);
		const server = await startAppServer({ dbPath, omitTz: true });
		await use(server);
		await server.stop();
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test('warns on Settings when TZ is unset and pages still render', async ({ server, page }) => {
	await page.goto(server.baseURL + '/auth/login');
	await page.getByLabel('Username').fill(SEED.member.username);
	await page.getByLabel('Password').fill(SEED.password);
	await page.getByRole('button', { name: 'Sign in' }).click();
	await expect(page).not.toHaveURL(/auth\/login/, { timeout: 8_000 });

	await page.goto(server.baseURL + '/settings');
	await expect(page.getByText("The server timezone (TZ) isn't set")).toBeVisible({
		timeout: 8_000
	});

	const res = await page.goto(server.baseURL + '/');
	expect(res?.status()).toBe(200);
	await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
});
