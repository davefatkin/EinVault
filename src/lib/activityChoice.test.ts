import { describe, it, expect } from 'vitest';
import { choiceCustomId, choiceHasDuration, choiceType, toChoice } from './activityChoice.js';

describe('activity choice', () => {
	it('choiceType', () => {
		expect(choiceType('custom:abc')).toBe('other');
		expect(choiceType('custom:')).toBeNull();
		expect(choiceType('walk')).toBe('walk');
		expect(choiceType('bogus')).toBeNull();
	});
	it('choiceCustomId', () => {
		expect(choiceCustomId('custom:abc')).toBe('abc');
		expect(choiceCustomId('custom:')).toBeNull();
		expect(choiceCustomId('walk')).toBeNull();
	});
	it('toChoice', () => {
		expect(toChoice('other', 'abc')).toBe('custom:abc');
		expect(toChoice('walk', null)).toBe('walk');
		expect(toChoice('walk', undefined)).toBe('walk');
	});
	it('choiceHasDuration', () => {
		expect(choiceHasDuration('custom:x', [{ id: 'x', hasDuration: false }])).toBe(false);
		expect(choiceHasDuration('custom:x', [{ id: 'x', hasDuration: true }])).toBe(true);
		expect(choiceHasDuration('custom:nope', [])).toBe(false);
		expect(choiceHasDuration('walk', [])).toBe(true);
	});
});
