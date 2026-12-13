import { getContext } from 'svelte';
import en from './en';
import it from './it';
import de from './de';
import es from './es';
import fr from './fr';
import pt from './pt';
import zhCN from './zh-CN';
import type { MessageKey } from './en';
import type { TimeFormat } from '#lib/timeFormat.js';

export type { MessageKey };
export type Locale = 'en' | 'it' | 'de' | 'es' | 'fr' | 'pt' | 'zh-CN';

export const SUPPORTED_LOCALES: Locale[] = ['de', 'en', 'es', 'fr', 'it', 'pt', 'zh-CN'];
export const DEFAULT_LOCALE: Locale = 'en';
export const LOCALE_LABELS: Record<Locale, string> = {
	en: 'English',
	it: 'Italiano',
	de: 'Deutsch',
	es: 'Español',
	fr: 'Français',
	pt: 'Português',
	'zh-CN': '简体中文'
};

const catalogs: Record<Locale, Record<string, string>> = {
	en,
	it,
	de,
	es,
	fr,
	pt,
	'zh-CN': zhCN
};

/** Resolve a raw string to a supported locale. */
export function resolveLocale(raw: string | null | undefined): Locale {
	if (!raw) return DEFAULT_LOCALE;
	const lower = raw.toLowerCase();
	// Exact match
	const exact = SUPPORTED_LOCALES.find((locale) => locale.toLowerCase() === lower);
	if (exact) return exact;
	// Only Simplified Chinese tags fall back to our Simplified Chinese catalog.
	if (lower === 'zh' || lower === 'zh-sg' || lower === 'zh-hans' || lower.startsWith('zh-hans-'))
		return 'zh-CN';
	// Language prefix match (e.g. "it-IT" → "it")
	const prefix = lower.split('-')[0];
	if (SUPPORTED_LOCALES.includes(prefix as Locale)) return prefix as Locale;
	return DEFAULT_LOCALE;
}

/** Parse the Accept-Language header and return the best supported locale. */
export function parseAcceptLanguage(header: string | null): Locale {
	if (!header) return DEFAULT_LOCALE;
	const entries = header
		.split(',')
		.map((part) => {
			const [lang, q] = part.trim().split(';q=');
			return { lang: lang.trim(), q: q ? parseFloat(q) : 1 };
		})
		.sort((a, b) => b.q - a.q);

	for (const { lang } of entries) {
		const resolved = resolveLocale(lang);
		if (resolved !== DEFAULT_LOCALE || lang.toLowerCase().startsWith('en')) return resolved;
	}
	return DEFAULT_LOCALE;
}

/** Translate a message key, with optional {param} interpolation. */
export function t(
	locale: Locale,
	key: MessageKey,
	params?: Record<string, string | number>
): string {
	const catalog = catalogs[locale] ?? catalogs[DEFAULT_LOCALE];
	let msg = catalog[key] ?? catalogs[DEFAULT_LOCALE][key] ?? key;
	if (params) {
		for (const [k, v] of Object.entries(params)) {
			msg = msg.replaceAll(`{${k}}`, () => String(v));
		}
	}
	return msg;
}

/** Get the current locale from Svelte context. Use in components only. */
export function getLocale(): Locale {
	return getContext<Locale>('locale') ?? DEFAULT_LOCALE;
}

/** Get the user's time format from Svelte context (null = match language). Use in components only. */
export function getTimeFormat(): TimeFormat | null {
	return getContext<TimeFormat | null>('timeFormat') ?? null;
}
