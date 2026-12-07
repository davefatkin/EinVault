import { describe, expect, it } from 'vitest';
import en from './en';
import de from './de';
import es from './es';
import fr from './fr';
import itCatalog from './it';
import pt from './pt';
import zhCN from './zh-CN';
import cs from './cs';
import { SUPPORTED_LOCALES, type Locale } from './index';

const catalogs: Record<Locale, Record<string, string>> = {
	de,
	en,
	es,
	fr,
	it: itCatalog,
	pt,
	'zh-CN': zhCN,
	cs
};

const EXTRA_CATEGORIES = ['zero', 'two', 'few', 'many'];

/** Plural families: every base with both `.one` and `.other` in en. */
const families = Object.keys(en)
	.filter((k) => k.endsWith('.one') && `${k.slice(0, -4)}.other` in en)
	.map((k) => k.slice(0, -4));
const familySet = new Set(families);

/** Splits `base.category` when `base` is a plural family, else null. */
function familyKey(key: string): { base: string; category: string } | null {
	const dot = key.lastIndexOf('.');
	const base = key.slice(0, dot);
	return familySet.has(base) ? { base, category: key.slice(dot + 1) } : null;
}

const placeholders = (s: string) => (s.match(/\{[a-zA-Z0-9_]+\}/g) ?? []).sort();
const withoutCount = (list: string[]) => list.filter((p) => p !== '{count}');

/** Categories `tp` can pick in this locale: exactly 1 is `one`, any other `one` becomes `other`. */
function reachableCategories(locale: Locale): Set<string> {
	const rules = new Intl.PluralRules(locale);
	const out = new Set<string>(['one']);
	for (let n = 0; n <= 200; n++) {
		if (n === 1) continue;
		const category = rules.select(n);
		out.add(category === 'one' ? 'other' : category);
	}
	return out;
}

describe('locale catalogs', () => {
	it('covers every supported locale', () => {
		expect(Object.keys(catalogs).sort()).toEqual([...SUPPORTED_LOCALES].sort());
	});

	it('finds the plural families', () => {
		expect(families).toContain('page.reminders.leadDays');
		expect(families).toContain('age.unit.years');
		expect(families).not.toContain('quickLog.skipped');
	});

	for (const locale of SUPPORTED_LOCALES) {
		const catalog = catalogs[locale];

		describe(locale, () => {
			it('has every English key and no unknown keys', () => {
				const missing = Object.keys(en).filter((k) => !(k in catalog));
				expect(missing).toEqual([]);
				const unknown = Object.keys(catalog).filter((k) => {
					if (k in en) return false;
					const f = familyKey(k);
					return !f || !EXTRA_CATEGORIES.includes(f.category);
				});
				expect(unknown).toEqual([]);
			});

			it('has no empty strings', () => {
				const empty = Object.keys(catalog).filter((k) => catalog[k].trim() === '');
				expect(empty).toEqual([]);
			});

			it('uses the same placeholders as English', () => {
				for (const [key, value] of Object.entries(catalog)) {
					const f = familyKey(key);
					if (!f) {
						expect(placeholders(value), `${locale} ${key}`).toEqual(
							placeholders(en[key as keyof typeof en])
						);
						continue;
					}
					// Family forms match the English `.other`. Only `.one` may leave out {count},
					// for a form like "Every day" or "1 month old".
					const expected = placeholders(en[`${f.base}.other` as keyof typeof en]);
					if (f.category !== 'one') {
						expect(placeholders(value), `${locale} ${key}`).toEqual(expected);
					} else {
						expect(withoutCount(placeholders(value)), `${locale} ${key}`).toEqual(
							withoutCount(expected)
						);
					}
				}
			});

			it('has no malformed placeholders', () => {
				const stray = Object.entries(catalog)
					.filter(([, value]) => /[{}]/.test(value.replace(/\{[a-zA-Z0-9_]+\}/g, '')))
					.map(([key]) => key);
				expect(stray).toEqual([]);
			});

			it('has every plural category the language uses', () => {
				const categories = [...reachableCategories(locale)];
				const missing = families.flatMap((base) =>
					categories.map((c) => `${base}.${c}`).filter((k) => !(k in catalog))
				);
				expect(missing).toEqual([]);
			});
		});
	}
});
