import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { EXPENSE_CATEGORIES } from '#lib/activityTypes.js';
import { localDateISO } from '#lib/date.js';
import { getAppSettings } from '#lib/server/app-settings.js';
import { hasSeveralPets, loadSpendingEntries } from '#lib/server/spending.js';
import {
	buildReport,
	hasNextPeriod,
	hasPreviousPeriod,
	parsePeriod,
	shiftPeriod
} from '#lib/spending.js';

const ROW_PAGE = 50;
const MAX_ROW_PAGES = 20;

export const load: PageServerLoad = async ({ params, locals, parent, url }) => {
	if (!locals.user) redirect(302, '/auth/login');
	if (locals.user.role === 'caretaker') redirect(302, '/care');
	const { companion } = await parent();
	const today = localDateISO();
	const period = parsePeriod(url.searchParams, today);
	const category = EXPENSE_CATEGORIES.find((c) => c === url.searchParams.get('category')) ?? null;
	// "Show more" grows the list a page at a time.
	const pages = Math.min(
		Math.max(1, Math.floor(Number(url.searchParams.get('show')) || 1)),
		MAX_ROW_PAGES
	);

	// With one pet there is nothing to switch to, so `pets` is ignored.
	const severalPets = await hasSeveralPets();
	const allPets = severalPets && url.searchParams.get('pets') === 'all';

	const [entries, { currency }] = await Promise.all([
		loadSpendingEntries({ companionId: params.companionId, allPets }),
		getAppSettings()
	]);
	const { currencies, rows } = buildReport(entries, {
		period,
		companionId: allPets ? null : params.companionId,
		category,
		appCurrency: currency
	});
	const oldest = entries.reduce((min, e) => (e.date < min ? e.date : min), today);

	return {
		companion,
		today,
		period,
		category,
		severalPets,
		allPets,
		previous: hasPreviousPeriod(period, oldest) ? shiftPeriod(period, -1) : null,
		next: hasNextPeriod(period, today) ? shiftPeriod(period, 1) : null,
		// False only when nothing was ever recorded, whatever the period.
		hasCosts: entries.length > 0,
		currencies,
		rows: rows.slice(0, pages * ROW_PAGE),
		// At the cap there is no next page, so "Show more" goes away.
		moreRows: rows.length > pages * ROW_PAGE && pages < MAX_ROW_PAGES ? pages + 1 : null
	};
};
