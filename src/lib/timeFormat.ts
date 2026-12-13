export const TIME_FORMATS = ['12h', '24h'] as const;
export type TimeFormat = (typeof TIME_FORMATS)[number];

/** Locale string for Intl APIs, with the hour cycle forced when a format is set. */
export function intlLocale(locale: string, tf: TimeFormat | null | undefined): string {
	if (!tf) return locale;
	return `${locale}-u-hc-${tf === '12h' ? 'h12' : 'h23'}`;
}

/** Parse a form value: '' is null (match language), invalid input is undefined. */
export function parseTimeFormat(raw: unknown): TimeFormat | null | undefined {
	if (raw === '') return null;
	if (raw === '12h' || raw === '24h') return raw;
	return undefined;
}

/** Example time (2:30 PM) rendered in the given locale and time format. */
export function exampleTime(locale: string, tf: TimeFormat | null): string {
	return new Date(Date.UTC(2000, 0, 1, 14, 30)).toLocaleTimeString(intlLocale(locale, tf), {
		hour: 'numeric',
		minute: '2-digit',
		timeZone: 'UTC'
	});
}
