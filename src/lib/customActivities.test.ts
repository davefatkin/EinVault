import { describe, it, expect } from 'vitest';
import { isValidIcon, durationAllowed, formatMinutes } from './customActivities';

describe('isValidIcon', () => {
	it('accepts a single grapheme', () => {
		expect(isValidIcon('👃')).toBe(true);
		expect(isValidIcon('👨‍👩‍👧')).toBe(true);
	});
	it('rejects multiple graphemes and empty', () => {
		expect(isValidIcon('ab')).toBe(false);
		expect(isValidIcon('')).toBe(false);
	});
	it('rejects a grapheme longer than 16 UTF-16 units', () => {
		expect(isValidIcon('👨‍👩‍👧‍👦‍👦‍👦')).toBe(false);
	});
});

describe('durationAllowed', () => {
	it('lets the custom activity win', () => {
		expect(durationAllowed('other', { hasDuration: true })).toBe(true);
		expect(durationAllowed('walk', { hasDuration: false })).toBe(false);
	});
	it('falls back to the built-in type', () => {
		expect(durationAllowed('walk', null)).toBe(true);
		expect(durationAllowed('meal', null)).toBe(false);
	});
});

describe('formatMinutes', () => {
	it('formats hours and minutes', () => {
		expect(formatMinutes(570)).toBe('9h 30m');
		expect(formatMinutes(45)).toBe('45m');
		expect(formatMinutes(60)).toBe('1h');
		expect(formatMinutes(0)).toBe('0m');
	});
});
