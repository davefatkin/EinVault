import { describe, it, expect } from 'vitest';
import {
	ACTIVITY_TIME_RANGES,
	isActivityTimeRange,
	parseActivityTimeRange,
	resolveActivityTimeWeeks,
	seriesPalette,
	weekSegments,
	seriesKey,
	weekStartOf,
	type ActivityTimeSeries
} from './activityTime';

describe('activity time ranges', () => {
	it('offers 4 weeks, 12 weeks and all time (0)', () => {
		expect(ACTIVITY_TIME_RANGES).toEqual([4, 12, 0]);
		expect(isActivityTimeRange(12)).toBe(true);
		expect(isActivityTimeRange(0)).toBe(true);
		expect(isActivityTimeRange(7)).toBe(false);
		expect(isActivityTimeRange('4')).toBe(false);
	});

	it('resolves stored values with a default of 4', () => {
		expect(resolveActivityTimeWeeks(12)).toBe(12);
		expect(resolveActivityTimeWeeks(0)).toBe(0);
		expect(resolveActivityTimeWeeks(8)).toBe(4);
		expect(resolveActivityTimeWeeks(7)).toBe(4);
		expect(resolveActivityTimeWeeks(null)).toBe(4);
		expect(resolveActivityTimeWeeks(undefined)).toBe(4);
	});
});

describe('parseActivityTimeRange', () => {
	it('accepts only the exact strings 4, 12 and 0', () => {
		expect(parseActivityTimeRange('0')).toBe(0);
		expect(parseActivityTimeRange('4')).toBe(4);
		expect(parseActivityTimeRange('12')).toBe(12);
		for (const bad of [null, '', ' ', '8', '4.0', '00', new File([], 'x')]) {
			expect(parseActivityTimeRange(bad)).toBeNull();
		}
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

describe('seriesPalette', () => {
	it('gives slots only to present series, built-ins first, then custom by name', () => {
		const palette = seriesPalette([
			custom('b', 'Zoomies'),
			builtin('grooming'),
			custom('a', 'Agility')
		]);
		expect(palette.ordered.map((s) => s.key)).toEqual(['type:grooming', 'custom:a', 'custom:b']);
		expect(palette.colors).toEqual({
			'type:grooming': 'var(--at-1)',
			'custom:a': 'var(--at-2)',
			'custom:b': 'var(--at-3)'
		});
		expect(palette.tail.size).toBe(0);
	});

	it('keeps built-ins in their usual order', () => {
		const palette = seriesPalette([builtin('play'), builtin('meal'), builtin('walk')]);
		expect(palette.ordered.map((s) => s.type)).toEqual(['walk', 'meal', 'play']);
	});

	it('gives 8 distinct slots and puts the rest in the neutral tail', () => {
		const ten = [
			builtin('walk'),
			builtin('play'),
			...Array.from({ length: 8 }, (_, i) => custom(`c${i}`, `Activity ${i}`))
		];
		const palette = seriesPalette(ten);
		const slotted = palette.ordered.slice(0, 8).map((s) => palette.colors[s.key]);
		expect(new Set(slotted).size).toBe(8);
		expect([...palette.tail]).toEqual(['custom:c6', 'custom:c7']);
		expect(palette.colors['custom:c6']).toBe('var(--at-neutral)');
	});
});

describe('weekSegments', () => {
	const ten = [
		builtin('walk'),
		builtin('play'),
		...Array.from({ length: 8 }, (_, i) => custom(`c${i}`, `Activity ${i}`))
	];
	const palette = seriesPalette(ten);
	const minutes = { 'type:walk': 30, 'custom:c0': 10, 'custom:c6': 15, 'custom:c7': 5 };

	it('merges the tail into one neutral segment after the slotted ones', () => {
		const segs = weekSegments(minutes, palette.ordered, palette);
		expect(segs.map((s) => [s.key, s.minutes])).toEqual([
			['type:walk', 30],
			['custom:c0', 10],
			['tail', 20]
		]);
		expect(segs[2].color).toBe('var(--at-neutral)');
		expect(segs[2].parts.map((p) => p.series.key)).toEqual(['custom:c6', 'custom:c7']);
		// Never two neighbors in the same color.
		for (let i = 1; i < segs.length; i++) expect(segs[i].color).not.toBe(segs[i - 1].color);
	});

	it('drops a hidden tail series from the merged segment', () => {
		const visible = palette.ordered.filter((s) => s.key !== 'custom:c7');
		const segs = weekSegments(minutes, visible, palette);
		expect(segs.at(-1)).toMatchObject({ key: 'tail', minutes: 15 });
	});

	it('draws no tail segment when the tail has no visible time', () => {
		const visible = palette.ordered.filter((s) => !palette.tail.has(s.key));
		expect(weekSegments(minutes, visible, palette).map((s) => s.key)).toEqual([
			'type:walk',
			'custom:c0'
		]);
	});
});
