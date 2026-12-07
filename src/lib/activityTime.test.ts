import { describe, it, expect } from 'vitest';
import {
	ACTIVITY_TIME_RANGES,
	isActivityTimeRange,
	resolveActivityTimeWeeks,
	seriesColors,
	seriesKey,
	weekStartOf,
	type ActivityTimeSeries
} from './activityTime';

describe('activity time ranges', () => {
	it('offers 4 and 12 weeks', () => {
		expect(ACTIVITY_TIME_RANGES).toEqual([4, 12]);
		expect(isActivityTimeRange(12)).toBe(true);
		expect(isActivityTimeRange(7)).toBe(false);
		expect(isActivityTimeRange('4')).toBe(false);
	});

	it('resolves stored values with a default of 4', () => {
		expect(resolveActivityTimeWeeks(12)).toBe(12);
		expect(resolveActivityTimeWeeks(7)).toBe(4);
		expect(resolveActivityTimeWeeks(null)).toBe(4);
		expect(resolveActivityTimeWeeks(undefined)).toBe(4);
	});
});

describe('seriesKey', () => {
	it('keys built-ins by type and custom activities by id', () => {
		expect(seriesKey('walk', null)).toBe('type:walk');
		expect(seriesKey('other', null)).toBe('type:other');
		expect(seriesKey('other', 'ca-scent')).toBe('custom:ca-scent');
	});
});

describe('weekStartOf', () => {
	it('finds the Monday or Sunday on or before a day', () => {
		// 2026-12-06 is a Sunday.
		expect(weekStartOf('2026-12-06', 1)).toBe('2026-11-30');
		expect(weekStartOf('2026-12-06', 0)).toBe('2026-12-06');
		expect(weekStartOf('2026-11-30', 1)).toBe('2026-11-30');
		expect(weekStartOf('2026-12-05', 0)).toBe('2026-11-29');
	});

	it('crosses month and year boundaries', () => {
		expect(weekStartOf('2027-01-01', 1)).toBe('2026-12-28');
	});
});

describe('seriesColors', () => {
	const builtin = (type: ActivityTimeSeries['type']): ActivityTimeSeries => ({
		key: `type:${type}`,
		type,
		customActivity: null
	});
	const custom = (id: string, name: string): ActivityTimeSeries => ({
		key: `custom:${id}`,
		type: 'other',
		customActivity: { name, icon: null }
	});

	it('gives built-ins fixed colors and custom activities the next slots by name', () => {
		const colors = seriesColors([
			builtin('grooming'),
			builtin('walk'),
			builtin('meal'),
			custom('b', 'Zoomies'),
			custom('a', 'Agility')
		]);
		expect(colors['type:walk']).toBe('var(--at-2)');
		expect(colors['type:grooming']).toBe('var(--at-3)');
		expect(colors['type:meal']).toBe('var(--at-neutral)');
		expect(colors['custom:a']).toBe('var(--at-4)');
		expect(colors['custom:b']).toBe('var(--at-5)');
	});

	it('folds custom activities past the last slot into the neutral color', () => {
		const many = Array.from({ length: 7 }, (_, i) => custom(`c${i}`, `Activity ${i}`));
		const colors = seriesColors(many);
		expect(colors['custom:c4']).toBe('var(--at-8)');
		expect(colors['custom:c5']).toBe('var(--at-neutral)');
		expect(colors['custom:c6']).toBe('var(--at-neutral)');
	});

	it('keeps a built-in color when other series come and go', () => {
		expect(seriesColors([builtin('play')])['type:play']).toBe('var(--at-1)');
	});
});
