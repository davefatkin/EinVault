import { describe, it, expect } from 'vitest';
import {
	parsePeriod,
	periodQuery,
	shiftPeriod,
	hasNextPeriod,
	hasPreviousPeriod,
	switchPeriod,
	monthScale,
	formatPercent,
	splitShares,
	buildReport,
	listQuery,
	type Period,
	type SpendingEntry,
	type SpendingLine,
	type SpendingPet
} from './spending';

const today = '2026-12-28';
const parse = (q: string) => parsePeriod(new URLSearchParams(q), today);
const year: Period = { kind: 'year', year: 2026 };
const month: Period = { kind: 'month', ym: '2026-12' };
const all: Period = { kind: 'all' };

describe('splitShares', () => {
	it('gives leftover units to ids in order', () => {
		expect([...splitShares(1000, ['b', 'a', 'c'])]).toEqual([
			['a', 334],
			['b', 333],
			['c', 333]
		]);
		expect([...splitShares(1, ['b', 'a'])]).toEqual([
			['a', 1],
			['b', 0]
		]);
	});

	it('returns nothing for no pets', () => {
		expect(splitShares(100, []).size).toBe(0);
	});

	it('leaves the ids it was given in their order', () => {
		const ids = Object.freeze(['b', 'a']) as string[];
		splitShares(3, ids);
		expect(ids).toEqual(['b', 'a']);
	});
});

describe('parsePeriod', () => {
	it('opens on the current year', () => {
		expect(parse('')).toEqual(year);
		expect(parse('period=junk')).toEqual(year);
		expect(parse('period=year')).toEqual(year);
	});

	it('reads a month, a year and all time', () => {
		expect(parse('period=month&at=2026-02')).toEqual({ kind: 'month', ym: '2026-02' });
		expect(parse('period=month&at=1999-07')).toEqual({ kind: 'month', ym: '1999-07' });
		expect(parse('period=year&at=2024')).toEqual({ kind: 'year', year: 2024 });
		expect(parse('period=all')).toEqual(all);
		expect(parse('period=month&at=1000-01')).toEqual({ kind: 'month', ym: '1000-01' });
		expect(parse('period=year&at=1000')).toEqual({ kind: 'year', year: 1000 });
	});

	it('falls back to the current period of the same kind', () => {
		for (const at of ['', '&at=2026-13', '&at=2027-01', '&at=2026-2', '&at=0202-05', '&at=junk'])
			expect(parse(`period=month${at}`)).toEqual(month);
		for (const at of ['2031', '2027', '999', '0202', '0999', '20260', 'junk'])
			expect(parse(`period=year&at=${at}`)).toEqual(year);
	});
});

describe('listQuery', () => {
	const query = (q: string) => listQuery(new URLSearchParams(q));

	it('keeps what the list was showing', () => {
		const full = 'period=month&at=2026-09&pets=all&category=toys&show=3';
		expect(query(full)).toBe(`?${full}`);
		expect(query('period=year&at=2024')).toBe('?period=year&at=2024');
		expect(query('period=all')).toBe('?period=all');
	});

	it('is empty when there is nothing to keep', () => {
		expect(query('')).toBe('');
	});

	it('drops unknown parameters and values', () => {
		expect(query('next=https://example.com&copy=1&/delete=&period=all')).toBe('?period=all');
		for (const q of [
			'period=//example.com',
			'at=2026-09%26x=1',
			'at=../../admin',
			'category=junk',
			'pets=one',
			'show=1e9',
			'show=-1',
			'category='
		])
			expect(query(q), q).toBe('');
	});
});

describe('period navigation', () => {
	it('writes a query that parses back', () => {
		expect(periodQuery(month)).toBe('period=month&at=2026-12');
		expect(periodQuery(year)).toBe('period=year&at=2026');
		expect(periodQuery(all)).toBe('period=all');
		for (const p of [month, year, all]) expect(parse(periodQuery(p))).toEqual(p);
	});

	it('shifts by one month or year', () => {
		expect(shiftPeriod({ kind: 'month', ym: '2026-01' }, -1)).toEqual({
			kind: 'month',
			ym: '2025-12'
		});
		expect(shiftPeriod({ kind: 'month', ym: '2025-12' }, 1)).toEqual({
			kind: 'month',
			ym: '2026-01'
		});
		expect(shiftPeriod(year, -1)).toEqual({ kind: 'year', year: 2025 });
		expect(shiftPeriod(all, 1)).toEqual(all);
	});

	it('stops at the current period', () => {
		expect(hasNextPeriod(year, today)).toBe(false);
		expect(hasNextPeriod(month, today)).toBe(false);
		expect(hasNextPeriod({ kind: 'year', year: 2025 }, today)).toBe(true);
		expect(hasNextPeriod({ kind: 'month', ym: '2026-11' }, today)).toBe(true);
		expect(hasNextPeriod(all, today)).toBe(false);
	});

	it('goes back no further than the oldest entry', () => {
		const oldest = '2025-11-30';
		expect(hasPreviousPeriod(year, oldest)).toBe(true);
		expect(hasPreviousPeriod({ kind: 'year', year: 2025 }, oldest)).toBe(false);
		expect(hasPreviousPeriod({ kind: 'year', year: 1999 }, oldest)).toBe(false);
		expect(hasPreviousPeriod({ kind: 'month', ym: '2025-12' }, oldest)).toBe(true);
		expect(hasPreviousPeriod({ kind: 'month', ym: '2025-11' }, oldest)).toBe(false);
		expect(hasPreviousPeriod(all, oldest)).toBe(false);
	});

	it('stays near the same dates when the kind changes', () => {
		expect(switchPeriod({ kind: 'month', ym: '2025-03' }, 'year', today)).toEqual({
			kind: 'year',
			year: 2025
		});
		expect(switchPeriod({ kind: 'year', year: 2025 }, 'month', today)).toEqual({
			kind: 'month',
			ym: '2025-12'
		});
		expect(switchPeriod(year, 'month', '2026-05-09')).toEqual({ kind: 'month', ym: '2026-05' });
		expect(switchPeriod(all, 'month', today)).toEqual(month);
		expect(switchPeriod(all, 'year', today)).toEqual(year);
		expect(switchPeriod(month, 'all', today)).toEqual(all);
		expect(switchPeriod(month, 'month', today)).toEqual(month);
	});
});

describe('bars', () => {
	it('scales months to the largest one', () => {
		expect(monthScale([0, 50, 200])).toEqual({ largest: 200, heights: [0, 25, 100] });
	});

	it('has no bars when every month is 0', () => {
		expect(monthScale([0, 0])).toEqual({ largest: 0, heights: [0, 0] });
	});

	it('writes whole percentages, and says so when a share is under one', () => {
		expect(formatPercent(43.4, 'en')).toBe('43%');
		expect(formatPercent(0.5, 'en')).toBe('1%');
		expect(formatPercent(0.49, 'en')).toBe('<1%');
		expect(formatPercent(43.4, 'de')).toBe('43\u00a0%');
	});
});

function freeze<T>(value: T): T {
	if (value && typeof value === 'object') {
		for (const child of Object.values(value)) freeze(child);
		Object.freeze(value);
	}
	return value;
}

const a: SpendingPet = { id: 'a', name: 'Ein', isActive: true };
const b: SpendingPet = { id: 'b', name: 'Zuri', isActive: false };

function entry(
	key: string,
	date: string,
	lines: SpendingLine[],
	companions: SpendingPet[],
	over: Partial<SpendingEntry> = {}
): SpendingEntry {
	return {
		key,
		source: 'expense',
		title: key,
		merchant: null,
		date,
		createdAt: 0,
		currency: 'USD',
		lines,
		companions,
		href: null,
		...over
	};
}

const e1 = entry(
	'E1',
	'2026-12-02',
	[
		{ category: 'food', amountMinor: 6000 },
		{ category: 'toys', amountMinor: 1401 },
		{ category: 'supplies', amountMinor: 1000 }
	],
	[a, b]
);
const e2 = entry('E2', '2026-01-31', [{ category: 'medical', amountMinor: 21200 }], [a]);
const e3 = entry('E3', '2025-12-31', [{ category: 'food', amountMinor: 500 }], [a]);
const e4 = entry('E4', '2026-03-01', [{ category: 'food', amountMinor: 900 }], [a], {
	currency: 'EUR'
});
const entries = freeze([e3, e4, e2, e1]);

function report(over: Partial<Parameters<typeof buildReport>[1]> = {}, list = entries) {
	return buildReport(list, {
		period: year,
		companionId: 'a',
		category: null,
		appCurrency: 'USD',
		...over
	});
}

const keys = (r: ReturnType<typeof buildReport>) => r.rows.map((row) => row.key);

describe('buildReport', () => {
	it("totals a pet's shares by category and month", () => {
		const { currencies, rows } = report();
		expect(currencies.map((c) => c.currency)).toEqual(['USD', 'EUR']);
		const [usd, eur] = currencies;
		expect(usd.totalMinor).toBe(25401);
		expect(usd.categories.map((c) => [c.category, c.amountMinor])).toEqual([
			['medical', 21200],
			['food', 3000],
			['toys', 701],
			['supplies', 500]
		]);
		expect(usd.categories[0].percent).toBeCloseTo((21200 / 25401) * 100);
		expect(usd.months).toEqual([21200, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4201]);
		expect(usd.companions).toEqual([]);
		expect(eur.totalMinor).toBe(900);
		expect(eur.categories).toEqual([{ category: 'food', amountMinor: 900, percent: 100 }]);
		expect(rows.map((r) => r.key)).toEqual(['E1', 'E4', 'E2']);
		expect(rows[0]).toEqual({
			key: 'E1',
			source: 'expense',
			title: 'E1',
			merchant: null,
			date: '2026-12-02',
			currency: 'USD',
			companions: [a, b],
			href: null,
			categories: ['food', 'toys', 'supplies'],
			shownMinor: 4201,
			fullMinor: 8401
		});
	});

	it('counts only the other pet’s share for that pet', () => {
		const result = report({ companionId: 'b' });
		expect(result.currencies.map((c) => [c.currency, c.totalMinor])).toEqual([['USD', 4200]]);
		expect(keys(result)).toEqual(['E1']);
	});

	it('counts a shared entry once across all pets, with per-pet shares', () => {
		const { currencies, rows } = report({ companionId: null });
		expect(currencies[0].totalMinor).toBe(29601);
		expect(currencies[0].companions).toEqual([
			{ id: 'a', name: 'Ein', amountMinor: 25401, percent: (25401 / 29601) * 100 },
			{ id: 'b', name: 'Zuri', amountMinor: 4200, percent: (4200 / 29601) * 100 }
		]);
		expect(rows.filter((r) => r.key === 'E1')).toEqual([
			expect.objectContaining({ shownMinor: 8401, fullMinor: 8401 })
		]);
	});

	it("gives each pet's share as a percentage of its own currency's total", () => {
		const euro = entry('P', '2026-05-05', [{ category: 'food', amountMinor: 400 }], [b], {
			currency: 'EUR'
		});
		const { currencies } = report({ companionId: null }, [e4, e1, euro]);
		expect(currencies.map((c) => c.companions.map((p) => [p.name, p.percent]))).toEqual([
			[
				['Ein', (4201 / 8401) * 100],
				['Zuri', (4200 / 8401) * 100]
			],
			[
				['Ein', (900 / 1300) * 100],
				['Zuri', (400 / 1300) * 100]
			]
		]);
	});

	it('orders equal pet amounts by name', () => {
		const shared = entry(
			'S',
			'2026-05-05',
			[{ category: 'food', amountMinor: 200 }],
			[
				{ id: 'a', name: 'Zuri', isActive: true },
				{ id: 'b', name: 'Ein', isActive: true }
			]
		);
		const [usd] = report({ companionId: null }, [shared]).currencies;
		expect(usd.companions.map((c) => c.name)).toEqual(['Ein', 'Zuri']);
	});

	it('orders equal category amounts by the category list', () => {
		const split = entry(
			'S',
			'2026-05-05',
			[
				{ category: 'other', amountMinor: 100 },
				{ category: 'food', amountMinor: 100 }
			],
			[a]
		);
		const { currencies, rows } = report({}, [split]);
		expect(currencies[0].categories.map((c) => c.category)).toEqual(['food', 'other']);
		expect(rows[0].categories).toEqual(['other', 'food']);
	});

	it('filters rows by category without changing totals', () => {
		const result = report({ category: 'toys' });
		expect(keys(result)).toEqual(['E1']);
		expect(result.rows[0]).toMatchObject({
			shownMinor: 701,
			fullMinor: 1401,
			categories: ['food', 'toys', 'supplies']
		});
		expect(result.currencies).toEqual(report().currencies);

		const allPets = report({ category: 'toys', companionId: null });
		expect(allPets.rows[0]).toMatchObject({ shownMinor: 1401, fullMinor: 1401 });
	});

	it('limits a month period to that month', () => {
		const result = report({ period: month });
		expect(keys(result)).toEqual(['E1']);
		expect(result.currencies.map((c) => [c.totalMinor, c.months])).toEqual([[4201, null]]);
	});

	it('counts every year under all time', () => {
		const result = report({ period: all });
		expect(keys(result)).toEqual(['E1', 'E4', 'E2', 'E3']);
		expect(result.currencies[0]).toMatchObject({ totalMinor: 25901, months: null });
	});

	it('is empty for a period with nothing in it', () => {
		expect(report({ period: { kind: 'year', year: 2020 } })).toEqual({ currencies: [], rows: [] });
	});

	it('puts the app currency first, then the rest by code', () => {
		expect(report({ appCurrency: 'EUR' }).currencies.map((c) => c.currency)).toEqual([
			'EUR',
			'USD'
		]);
		expect(report({ appCurrency: 'JPY' }).currencies.map((c) => c.currency)).toEqual([
			'EUR',
			'USD'
		]);
	});

	it('ignores an entry with no pets', () => {
		const orphan = entry('O', '2026-12-03', [{ category: 'food', amountMinor: 100 }], [], {
			currency: 'GBP'
		});
		for (const companionId of ['a', null])
			expect(report({ companionId }, [orphan])).toEqual({ currencies: [], rows: [] });
	});

	it('keeps the row for a pet whose share rounds to nothing', () => {
		const penny = entry('P', '2026-05-05', [{ category: 'food', amountMinor: 1 }], [a, b]);
		const { currencies, rows } = report({ companionId: 'b' }, [penny]);
		expect(rows).toEqual([expect.objectContaining({ shownMinor: 0, fullMinor: 1 })]);
		expect(currencies).toEqual([
			{
				currency: 'USD',
				totalMinor: 0,
				categories: [],
				companions: [],
				months: Array(12).fill(0)
			}
		]);
		const [usd] = report({ companionId: null }, [penny]).currencies;
		expect(usd.companions).toEqual([{ id: 'a', name: 'Ein', amountMinor: 1, percent: 100 }]);
	});

	it('sorts rows by date, then creation, newest first', () => {
		const line: SpendingLine[] = [{ category: 'food', amountMinor: 1 }];
		const list = freeze([
			entry('old', '2026-05-05', line, [a], { createdAt: 1 }),
			entry('earlier', '2026-05-04', line, [a], { createdAt: 9 }),
			entry('new', '2026-05-05', line, [a], { createdAt: 2 })
		]);
		expect(keys(report({}, list))).toEqual(['new', 'old', 'earlier']);
	});
});
