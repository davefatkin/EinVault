import { describe, expect, it } from 'vitest';
import { exampleTime, intlLocale, parseTimeFormat } from '#lib/timeFormat.js';

const norm = (s: string) => s.replace(/\s/g, ' ');

describe('intlLocale', () => {
	it('returns the locale unchanged without a format', () => {
		expect(intlLocale('en', null)).toBe('en');
		expect(intlLocale('de', undefined)).toBe('de');
	});

	it('adds the hour cycle extension', () => {
		expect(intlLocale('en', '24h')).toBe('en-u-hc-h23');
		expect(intlLocale('zh-CN', '12h')).toBe('zh-CN-u-hc-h12');
	});
});

describe('parseTimeFormat', () => {
	it('maps empty to null and valid values to themselves', () => {
		expect(parseTimeFormat('')).toBeNull();
		expect(parseTimeFormat('12h')).toBe('12h');
		expect(parseTimeFormat('24h')).toBe('24h');
	});

	it('rejects anything else', () => {
		for (const v of ['13h', 'h23', null, undefined, 42]) {
			expect(parseTimeFormat(v)).toBeUndefined();
		}
	});
});

describe('exampleTime', () => {
	it('follows the language when no format is set', () => {
		expect(norm(exampleTime('en', null))).toBe('2:30 PM');
		expect(exampleTime('de', null)).toBe('14:30');
	});

	it('honors an explicit format', () => {
		expect(exampleTime('en', '24h')).toBe('14:30');
		expect(norm(exampleTime('de', '12h'))).toBe('2:30 PM');
		expect(norm(exampleTime('zh-CN', '12h'))).toBe('下午2:30');
	});

	it('renders midnight as 00:05 in 24h, not 24:05', () => {
		const s = new Date(Date.UTC(2000, 0, 1, 0, 5)).toLocaleTimeString(intlLocale('en', '24h'), {
			hour: 'numeric',
			minute: '2-digit',
			timeZone: 'UTC'
		});
		expect(s).toBe('00:05');
	});
});
