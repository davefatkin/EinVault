import { expect, type Page } from '@playwright/test';

// Locates the calendar feed URL input after Enable has been clicked.
// Svelte sets `value` as a DOM property (not HTML attribute), so attribute
// CSS selectors like [value*="..."] do not match. Instead locate by readonly +
// the font-mono class that the calendar card uses; sr-only readonly inputs are
// hidden, so the first visible one is always the feed URL.
export async function enableAndGetUrl(page: Page, settingsPath: string): Promise<string> {
	await page.goto(settingsPath);
	// With fullyParallel scheduling, an earlier calendar test in the same
	// worker may have left the feed enabled. The URL is only shown once, right
	// after enabling, so an enabled feed shows Regenerate instead of Enable.
	// Both post to ?/calendarEnable, and the page that comes back reveals the
	// URL. Wait for either button, then click the one that rendered.
	const enableButton = page.getByRole('button', { name: 'Enable calendar feed' });
	const regenerateButton = page.getByRole('button', { name: 'Regenerate URL' });
	const urlInput = page.locator('input[readonly].font-mono');
	await expect(enableButton.or(regenerateButton)).toBeVisible({ timeout: 15_000 });
	if (await enableButton.isVisible()) {
		await enableButton.click();
	} else {
		await regenerateButton.click();
	}
	await expect(urlInput).toBeVisible({ timeout: 8_000 });
	return await urlInput.inputValue();
}
