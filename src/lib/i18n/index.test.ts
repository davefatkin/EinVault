import { describe, expect, it } from 'vitest';
import { LOCALE_LABELS, parseAcceptLanguage, resolveLocale, t, tp, type Locale } from './index';

describe('Simplified Chinese locale', () => {
	it('recognizes browser and saved locale codes', () => {
		expect(resolveLocale('zh-CN')).toBe('zh-CN');
		expect(resolveLocale('zh-cn')).toBe('zh-CN');
		expect(resolveLocale('zh')).toBe('zh-CN');
		expect(resolveLocale('zh-SG')).toBe('zh-CN');
		expect(resolveLocale('zh-Hans')).toBe('zh-CN');
		expect(resolveLocale('zh-Hans-CN')).toBe('zh-CN');
		expect(resolveLocale('zh-TW')).toBe('en');
		expect(resolveLocale('zh-HK')).toBe('en');
		expect(resolveLocale('zh-Hant')).toBe('en');
		expect(resolveLocale('zh-Hant-TW')).toBe('en');
		expect(parseAcceptLanguage('zh-TW,en;q=0.8')).toBe('en');
		expect(parseAcceptLanguage('zh-CN,zh;q=0.9,en;q=0.8')).toBe('zh-CN');
		expect(LOCALE_LABELS['zh-CN']).toBe('简体中文');
	});
	it('interpolates parameters', () => {
		expect(t('zh-CN', 'overview.greeting', { name: 'Ein' })).toBe('你好，Ein');
	});
});

describe('Czech locale', () => {
	it('recognizes browser and saved locale codes', () => {
		expect(resolveLocale('cs')).toBe('cs');
		expect(resolveLocale('cs-CZ')).toBe('cs');
		expect(parseAcceptLanguage('cs-CZ,cs;q=0.9,en;q=0.8')).toBe('cs');
		expect(LOCALE_LABELS.cs).toBe('Čeština');
	});
	it('uses the few form for 2 to 4', () => {
		expect(tp('cs', 'age.unit.days', 1)).toBe('1 den');
		expect(tp('cs', 'age.unit.days', 2)).toBe('2 dny');
		expect(tp('cs', 'age.unit.days', 4)).toBe('4 dny');
		expect(tp('cs', 'age.unit.days', 5)).toBe('5 dní');
		expect(tp('cs', 'age.unit.days', 0)).toBe('0 dní');
		expect(tp('cs', 'page.reminders.detailEveryDays', 1)).toBe('Každý den');
		expect(tp('cs', 'page.reminders.detailEveryDays', 3)).toBe('Každé 3 dny');
		expect(tp('cs', 'page.reminders.detailEveryDays', 10)).toBe('Každých 10 dnů');
	});
});

describe('tp', () => {
	it('picks one for exactly 1 and other for everything else in English', () => {
		expect(tp('en', 'page.reminders.leadDays', 1)).toBe('1 day');
		expect(tp('en', 'page.reminders.leadDays', 2)).toBe('2 days');
		expect(tp('en', 'page.reminders.leadDays', 0)).toBe('0 days');
		expect(tp('en', 'page.dashboard.heroRecentActivity', 1)).toBe('1 activity');
	});

	it('uses one only for 1, even where CLDR also calls 0 one', () => {
		expect(new Intl.PluralRules('fr').select(0)).toBe('one');
		expect(tp('fr', 'page.reminders.leadDays', 0)).toBe('0 jours');
		expect(tp('fr', 'page.reminders.leadDays', 1)).toBe('1 jour');
		expect(tp('pt', 'page.reminders.leadDays', 0)).toBe('0 dias');
	});

	it('falls back to other when the locale has no key for the category', () => {
		// fr has no .many keys; large round numbers are "many" in recent CLDR.
		expect(tp('fr', 'page.reminders.leadDays', 1_000_000)).toBe('1000000 jours');
	});

	it('falls back to English for an unknown locale instead of throwing', () => {
		expect(tp('zh_CN' as Locale, 'page.reminders.leadDays', 2)).toBe('2 days');
		expect(tp('' as Locale, 'page.reminders.leadDays', 1)).toBe('1 day');
	});

	it('keeps distinct one texts in a language without plurals', () => {
		expect(tp('zh-CN', 'page.reminders.detailEveryDays', 1)).toBe('每天');
		expect(tp('zh-CN', 'page.reminders.detailEveryDays', 3)).toBe('每 3 天');
	});

	it('fills in count and the other parameters', () => {
		expect(tp('en', 'celebration.months', 1, { name: 'Ein' })).toBe('Ein is 1 month old today!');
		expect(tp('en', 'celebration.months', 3, { name: 'Ein' })).toBe('Ein is 3 months old today!');
		expect(tp('en', 'page.sheet.photosIncluded', 1, { n: 0, m: 1 })).toBe('0 of 1 photo included');
		expect(tp('en', 'page.sheet.photosIncluded', 4, { n: 1, m: 4 })).toBe('1 of 4 photos included');
		expect(tp('en', 'email.reminderUpcoming.subjectDays', 3, { title: 'Vet', days: 3 })).toBe(
			'Coming up in 3 days: Vet'
		);
	});
});
