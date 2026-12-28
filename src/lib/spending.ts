import { EXPENSE_CATEGORIES, type ExpenseCategory } from '#lib/activityTypes.js';
import { parseYmd } from '#lib/date.js';

export const MAX_EXPENSE_TITLE_LEN = 200;
export const MAX_MERCHANT_LEN = 200;
export const MAX_EXPENSE_AMOUNT_MINOR = 1_000_000_000;
/** Anything earlier is a year typed wrong. */
export const MIN_EXPENSE_DATE = '1900-01-01';

export type SpendingLine = { category: ExpenseCategory; amountMinor: number };
export type SpendingPet = { id: string; name: string; isActive: boolean };
export type SpendingEntry = {
	key: string; // 'expense:{id}' or 'supply:{eventId}'
	source: 'expense' | 'supply';
	title: string | null;
	merchant: string | null;
	date: string; // local YYYY-MM-DD
	createdAt: number; // ms; breaks ties within a day, newest first
	currency: string;
	lines: SpendingLine[]; // full amounts, in line order
	companions: SpendingPet[];
	href: string | null;
};

/** The expense form's fields as typed. */
export type ExpenseFormValues = {
	lines: { amount: string; category: string }[];
	date: string;
	title: string;
	merchant: string;
	note: string;
	companionIds: string[];
	documentId: string;
	healthEventId: string;
};

export type Period =
	{ kind: 'month'; ym: string } | { kind: 'year'; year: number } | { kind: 'all' };

/**
 * Reads `period` and `at`; a missing, malformed or future `at`, or one before
 * the year 1000, means the current one.
 */
export function parsePeriod(params: URLSearchParams, today: string): Period {
	const kind = params.get('period');
	const at = params.get('at') ?? '';
	if (kind === 'all') return { kind };
	if (kind === 'month') {
		const current = today.slice(0, 7);
		return { kind, ym: parseYmd(`${at}-01`) && at >= '1000' && at <= current ? at : current };
	}
	const current = Number(today.slice(0, 4));
	const valid = /^[1-9]\d{3}$/.test(at) && Number(at) <= current;
	return { kind: 'year', year: valid ? Number(at) : current };
}

export function periodQuery(p: Period): string {
	if (p.kind === 'all') return 'period=all';
	return `period=${p.kind}&at=${p.kind === 'month' ? p.ym : p.year}`;
}

/** The list's own parameters and the values each may have, in the order its links use. */
const LIST_PARAMS: Record<string, (value: string) => boolean> = {
	period: (v) => ['month', 'year', 'all'].includes(v),
	at: (v) => /^\d{4}(-\d{2})?$/.test(v),
	pets: (v) => v === 'all',
	category: (v) => EXPENSE_CATEGORIES.some((c) => c === v),
	show: (v) => /^\d{1,6}$/.test(v)
};

/**
 * What the Spending list is showing, as a query to carry to an expense and back,
 * or '' for the plain list. Anything else in `params` is dropped.
 */
export function listQuery(params: Pick<URLSearchParams, 'get'>): string {
	const kept = Object.entries(LIST_PARAMS).flatMap(([name, valid]) => {
		const value = params.get(name);
		return value !== null && valid(value) ? [`${name}=${value}`] : [];
	});
	return kept.length > 0 ? `?${kept.join('&')}` : '';
}

export function shiftPeriod(p: Period, delta: 1 | -1): Period {
	if (p.kind === 'all') return p;
	if (p.kind === 'year') return { kind: 'year', year: p.year + delta };
	const [y, m] = p.ym.split('-').map(Number);
	return { kind: 'month', ym: new Date(Date.UTC(y, m - 1 + delta)).toISOString().slice(0, 7) };
}

export function hasNextPeriod(p: Period, today: string): boolean {
	if (p.kind === 'all') return false;
	if (p.kind === 'year') return p.year < Number(today.slice(0, 4));
	return p.ym < today.slice(0, 7);
}

/** Whether to offer going back: not past the period of the oldest entry. */
export function hasPreviousPeriod(p: Period, oldest: string): boolean {
	if (p.kind === 'all') return false;
	if (p.kind === 'year') return p.year > Number(oldest.slice(0, 4));
	return p.ym > oldest.slice(0, 7);
}

/** The same dates seen as another kind: a year opens its last month so far. */
export function switchPeriod(p: Period, kind: Period['kind'], today: string): Period {
	if (kind === p.kind) return p;
	if (kind === 'all') return { kind };
	const current = today.slice(0, 7);
	if (kind === 'year') {
		return { kind, year: Number((p.kind === 'month' ? p.ym : current).slice(0, 4)) };
	}
	const december = p.kind === 'year' ? `${p.year}-12` : current;
	return { kind, ym: december < current ? december : current };
}

/** The largest month, and each month's bar as a percentage of it. */
export function monthScale(months: number[]): { largest: number; heights: number[] } {
	const largest = Math.max(...months);
	return {
		largest,
		heights: months.map((amount) => (largest > 0 ? (amount / largest) * 100 : 0))
	};
}

/** A whole percentage; a share too small for 1% says so instead of "0%". */
export function formatPercent(percent: number, locale: string): string {
	const whole = Math.round(percent);
	const text = new Intl.NumberFormat(locale, { style: 'percent' }).format(Math.max(whole, 1) / 100);
	return whole === 0 ? `<${text}` : text;
}

/**
 * Splits an amount evenly. Leftover minor units go one each to the ids in
 * plain string order, so the shares always add up to the amount.
 */
export function splitShares(amountMinor: number, companionIds: string[]): Map<string, number> {
	const ids = [...companionIds].sort();
	const base = Math.floor(amountMinor / ids.length);
	const extra = amountMinor % ids.length;
	return new Map(ids.map((id, i) => [id, base + (i < extra ? 1 : 0)]));
}

/** What one pet pays of an expense. Each line is split on its own, as in the report. */
export function petShare(lines: SpendingLine[], companionIds: string[], id: string): number {
	return lines.reduce(
		(sum, line) => sum + (splitShares(line.amountMinor, companionIds).get(id) ?? 0),
		0
	);
}

export type CurrencyReport = {
	currency: string;
	totalMinor: number;
	categories: { category: ExpenseCategory; amountMinor: number; percent: number }[]; // percent is 0-100, unrounded
	companions: { id: string; name: string; amountMinor: number; percent: number }[]; // empty in the pet view
	months: number[] | null; // 12 totals for a year period, else null
};
export type SpendingRowView = Omit<SpendingEntry, 'lines' | 'createdAt'> & {
	categories: ExpenseCategory[];
	shownMinor: number; // the pet's share, or the full amount in the all-pets view
	fullMinor: number;
};

type Totals = {
	total: number;
	categories: Map<ExpenseCategory, number>;
	pets: Map<string, { name: string; amount: number }>;
	months: number[] | null;
};

function inPeriod(date: string, p: Period): boolean {
	if (p.kind === 'all') return true;
	return date.startsWith(p.kind === 'month' ? p.ym : `${p.year}-`);
}

function currencyReport(currency: string, totals: Totals): CurrencyReport {
	return {
		currency,
		totalMinor: totals.total,
		// Tuple order first, so the stable sort keeps it for equal amounts.
		categories: EXPENSE_CATEGORIES.map((category) => ({
			category,
			amountMinor: totals.categories.get(category) ?? 0
		}))
			.filter((c) => c.amountMinor > 0)
			.sort((x, y) => y.amountMinor - x.amountMinor)
			.map((c) => ({ ...c, percent: (c.amountMinor / totals.total) * 100 })),
		companions: [...totals.pets]
			.map(([id, pet]) => ({ id, name: pet.name, amountMinor: pet.amount }))
			.filter((c) => c.amountMinor > 0)
			.sort((x, y) => y.amountMinor - x.amountMinor || x.name.localeCompare(y.name))
			.map((c) => ({ ...c, percent: (c.amountMinor / totals.total) * 100 })),
		months: totals.months
	};
}

export function buildReport(
	entries: SpendingEntry[],
	opts: {
		period: Period;
		companionId: string | null; // null is the all-pets view
		category: ExpenseCategory | null; // filters rows only, never totals
		appCurrency: string;
	}
): { currencies: CurrencyReport[]; rows: SpendingRowView[] } {
	const { period, companionId, category, appCurrency } = opts;
	const byCurrency = new Map<string, Totals>();
	const rows: SpendingRowView[] = [];
	const newestFirst = [...entries].sort(
		(x, y) => y.date.localeCompare(x.date) || y.createdAt - x.createdAt
	);

	for (const entry of newestFirst) {
		const ids = entry.companions.map((c) => c.id);
		if (!ids.length || !inPeriod(entry.date, period)) continue;
		if (companionId !== null && !ids.includes(companionId)) continue;

		let totals = byCurrency.get(entry.currency);
		if (!totals) {
			totals = {
				total: 0,
				categories: new Map(),
				pets: new Map(),
				months: period.kind === 'year' ? Array<number>(12).fill(0) : null
			};
			byCurrency.set(entry.currency, totals);
		}

		let shownMinor = 0;
		let fullMinor = 0;
		for (const line of entry.lines) {
			const shares = splitShares(line.amountMinor, ids);
			const amount = companionId === null ? line.amountMinor : (shares.get(companionId) ?? 0);
			totals.total += amount;
			totals.categories.set(line.category, (totals.categories.get(line.category) ?? 0) + amount);
			if (totals.months) totals.months[Number(entry.date.slice(5, 7)) - 1] += amount;
			if (companionId === null) {
				for (const { id, name } of entry.companions) {
					const pet = totals.pets.get(id) ?? { name, amount: 0 };
					pet.amount += shares.get(id) ?? 0;
					totals.pets.set(id, pet);
				}
			}
			if (category === null || line.category === category) {
				shownMinor += amount;
				fullMinor += line.amountMinor;
			}
		}

		if (category !== null && !entry.lines.some((l) => l.category === category)) continue;
		rows.push({
			key: entry.key,
			source: entry.source,
			title: entry.title,
			merchant: entry.merchant,
			date: entry.date,
			currency: entry.currency,
			companions: entry.companions,
			href: entry.href,
			categories: [...new Set(entry.lines.map((l) => l.category))],
			shownMinor,
			fullMinor
		});
	}

	const currencies = [...byCurrency]
		.sort(([x], [y]) => Number(y === appCurrency) - Number(x === appCurrency) || x.localeCompare(y))
		.map(([currency, totals]) => currencyReport(currency, totals));
	return { currencies, rows };
}
