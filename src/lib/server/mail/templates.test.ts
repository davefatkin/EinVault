import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildShiftEmail, formatWhen } from './templates.js';

const norm = (s: string) => s.replace(/\s/g, ' ');
const when = new Date(Date.UTC(2026, 2, 4, 7, 5));

describe('mail time format', () => {
	let prevTz: string | undefined;
	beforeAll(() => {
		prevTz = process.env.TZ;
		process.env.TZ = 'UTC';
	});
	afterAll(() => {
		if (prevTz === undefined) delete process.env.TZ;
		else process.env.TZ = prevTz;
	});

	it('null matches default', () => {
		expect(formatWhen('en', when)).toBe(formatWhen('en', when, null));
		expect(norm(formatWhen('en', when))).toContain('AM');
	});
	it('12h overrides de', () => {
		const s = norm(formatWhen('de', when, '12h'));
		expect(s).toBe('04.03.2026, 7:05 AM');
		expect(s).not.toContain('07:05');
	});
	it('12h zh-CN', () => {
		expect(norm(formatWhen('zh-CN' as never, when, '12h'))).toBe('2026年3月4日 上午7:05');
	});
	it('24h en', () => {
		expect(norm(formatWhen('en', when, '24h'))).toBe('Mar 4, 2026, 07:05');
	});
	it('shift email honors user format', () => {
		const m = buildShiftEmail(
			'en',
			{ displayName: 'A', email: 'a@x', timeFormat: '24h' },
			'shiftStart',
			'B',
			{ startAt: when, endAt: when },
			null
		);
		expect(m.text).toContain('07:05');
		expect(m.text).not.toContain('AM');
	});
});
