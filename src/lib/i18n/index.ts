import { getContext } from 'svelte';
import en from './en';
import it from './it';
import de from './de';
import es from './es';
import fr from './fr';
import pt from './pt';
import zhCN from './zh-CN';
import cs from './cs';
import type { MessageKey } from './en';
import type { TimeFormat } from '#lib/timeFormat.js';

export type { MessageKey };

/**
 * A plural family: `base` such that `${base}.one` and `${base}.other` are both message keys.
 * Pick a string from it with `tp`.
 */
export type PluralBase = {
	[K in MessageKey]: K extends `${infer B}.one`
		? `${B}.other` extends MessageKey
			? B
			: never
		: never;
}[MessageKey];

/** CLDR plural categories beyond one/other that a locale may add to a family (e.g. cs `.few`). */
export type PluralExtraKey = `${PluralBase}.${'zero' | 'two' | 'few' | 'many'}`;

/** A locale catalog: every English key, plus any extra plural categories the language needs. */
export type Catalog = Record<MessageKey, string> & Partial<Record<PluralExtraKey, string>>;

export type Locale = 'en' | 'it' | 'de' | 'es' | 'fr' | 'pt' | 'zh-CN' | 'cs';

export const SUPPORTED_LOCALES: Locale[] = ['cs', 'de', 'en', 'es', 'fr', 'it', 'pt', 'zh-CN'];
export const DEFAULT_LOCALE: Locale = 'en';
export const LOCALE_LABELS: Record<Locale, string> = {
	en: 'English',
	it: 'Italiano',
	de: 'Deutsch',
	es: 'Español',
	fr: 'Français',
	pt: 'Português',
	'zh-CN': '简体中文',
	cs: 'Čeština'
};

const catalogs: Record<Locale, Record<string, string>> = {
	en,
	it,
	de,
	es,
	fr,
	pt,
	'zh-CN': zhCN,
	cs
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

function interpolate(msg: string, params?: Record<string, string | number>): string {
	if (params) {
		for (const [k, v] of Object.entries(params)) {
			msg = msg.replaceAll(`{${k}}`, () => String(v));
		}
	}
	return msg;
}

/** Translate a message key, with optional {param} interpolation. */
export function t(
	locale: Locale,
	key: MessageKey,
	params?: Record<string, string | number>
): string {
	const catalog = catalogs[locale] ?? catalogs[DEFAULT_LOCALE];
	return interpolate(catalog[key] ?? catalogs[DEFAULT_LOCALE][key] ?? key, params);
}

const pluralRules = new Map<Locale, Intl.PluralRules>();

/**
 * The plural category for `count`. Exactly 1 is always `one`; any other count that CLDR
 * calls `one` (0 in fr/pt) is treated as `other`, so `.one` strings can say "1" or drop the
 * number. Languages whose `one` also covers 21, 31, ... (ru, uk) would need this revisited.
 */
function pluralCategory(locale: Locale, count: number): Intl.LDMLPluralRule {
	if (count === 1) return 'one';
	let rules = pluralRules.get(locale);
	if (!rules) {
		rules = new Intl.PluralRules(locale);
		pluralRules.set(locale, rules);
	}
	const category = rules.select(count);
	return category === 'one' ? 'other' : category;
}

/**
 * Translate the form of a plural family that fits `count`, e.g.
 * `tp(locale, 'page.reminders.leadDays', 3)`. Looks up `${base}.${category}`, then
 * `${base}.other`, then the same two in English. `{count}` is filled in automatically;
 * pass any other placeholders in `params`.
 */
export function tp(
	locale: Locale,
	base: PluralBase,
	count: number,
	params?: Record<string, string | number>
): string {
	const loc: Locale = locale in catalogs ? locale : DEFAULT_LOCALE;
	const category = pluralCategory(loc, count);
	const catalog = catalogs[loc];
	const fallback = catalogs[DEFAULT_LOCALE];
	const msg =
		catalog[`${base}.${category}`] ??
		catalog[`${base}.other`] ??
		fallback[`${base}.${category}`] ??
		fallback[`${base}.other`] ??
		`${base}.other`;
	return interpolate(msg, { count, ...params });
}

/** Get the current locale from Svelte context. Use in components only. */
export function getLocale(): Locale {
	return getContext<Locale>('locale') ?? DEFAULT_LOCALE;
}

/** Get the user's time format from Svelte context (null = match language). Use in components only. */
export function getTimeFormat(): TimeFormat | null {
	return getContext<TimeFormat | null>('timeFormat') ?? null;
}
