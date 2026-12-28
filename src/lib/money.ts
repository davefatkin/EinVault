/** Digits after the decimal point for a currency (2 for USD, 0 for JPY). */
export function currencyDigits(currency: string): number {
	return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
		.maximumFractionDigits as number;
}

/** True when the runtime knows the ISO 4217 code. */
export function isValidCurrency(code: string): boolean {
	return (Intl.supportedValuesOf('currency') as string[]).includes(code);
}

/** Formats an amount in minor units (cents) for display. */
export function formatMoney(minor: number, currency: string, locale: string): string {
	const digits = currencyDigits(currency);
	return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(
		minor / 10 ** digits
	);
}

/**
 * Parses user input into minor units. Accepts `.` or `,` as the decimal
 * separator. Empty input is null; negatives, junk and extra digits are 'invalid'.
 */
export function parseMoney(raw: string, currency: string): number | null | 'invalid' {
	const text = raw.trim();
	if (!text) return null;
	const match = /^(\d+)(?:[.,](\d*))?$/.exec(text);
	if (!match) return 'invalid';
	const digits = currencyDigits(currency);
	const frac = match[2] ?? '';
	if (frac.length > digits) return 'invalid';
	const minor = Number(match[1] + frac.padEnd(digits, '0'));
	return Number.isSafeInteger(minor) ? minor : 'invalid';
}

/** Writes an amount in minor units the way `parseMoney` reads it back, for a form field. */
export function moneyInput(minor: number, currency: string): string {
	const digits = currencyDigits(currency);
	const text = String(minor).padStart(digits + 1, '0');
	return digits === 0 ? text : `${text.slice(0, -digits)}.${text.slice(-digits)}`;
}

/** Adds up typed amounts in minor units. Blank ones count as 0. */
export function sumMoney(raws: string[], currency: string): number | 'invalid' {
	let sum = 0;
	for (const raw of raws) {
		const minor = parseMoney(raw, currency);
		if (minor === 'invalid') return 'invalid';
		sum += minor ?? 0;
	}
	return sum;
}

/** The currencies the admin setting offers; any other code the runtime knows is still accepted. */
export const COMMON_CURRENCIES = [
	'USD',
	'EUR',
	'GBP',
	'CAD',
	'AUD',
	'CHF',
	'JPY',
	'CNY',
	'INR',
	'NZD',
	'SEK',
	'NOK',
	'DKK',
	'CZK',
	'BRL',
	'MXN'
] as const;
