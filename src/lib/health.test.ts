import { describe, it, expect } from 'vitest';
import {
	healthEventPrefillUrl,
	medicationReminderPrefillUrl,
	reminderAllowsLogEvent,
	reminderLogEventUrl,
	prefillAtValue
} from '#lib/health.js';
import { localDatetimeValue } from '#lib/date.js';

describe('medicationReminderPrefillUrl', () => {
	it('prefills a medication reminder linked to the medication', () => {
		const url = new URL(
			medicationReminderPrefillUrl('c1', { id: 'm 1', name: 'Carprofen', dose: '1 tablet' }),
			'http://x'
		);
		expect(url.pathname).toBe('/c1/reminders');
		expect(Object.fromEntries(url.searchParams)).toEqual({
			new: '1',
			title: 'Carprofen',
			type: 'medication',
			description: '1 tablet',
			medicationId: 'm 1'
		});
	});
	it('leaves the notes empty without a dose', () => {
		const url = medicationReminderPrefillUrl('c1', { id: 'm1', name: 'Chew', dose: null });
		expect(url).not.toContain('description=');
	});
});

describe('Log event for reminders', () => {
	const base = {
		id: 'r1',
		dueAt: new Date('2026-06-10T14:30:00Z'),
		companionId: 'c1',
		type: 'vet' as const,
		title: 'Checkup',
		description: null,
		medicationId: null
	};
	it('is offered for mapped types only when the reminder has no medication', () => {
		expect(reminderAllowsLogEvent(base)).toBe(true);
		expect(reminderAllowsLogEvent({ ...base, type: 'grooming' })).toBe(false);
		expect(reminderAllowsLogEvent({ ...base, medicationId: 'm1' })).toBe(false);
	});
	it('is never offered for medication reminders, linked or not', () => {
		expect(reminderAllowsLogEvent({ type: 'medication', medicationId: null })).toBe(false);
		expect(reminderAllowsLogEvent({ type: 'medication', medicationId: 'm1' })).toBe(false);
	});
	it('has a follow-up URL exactly when the button is offered', () => {
		expect(reminderLogEventUrl(base)).toMatch(/^\/c1\/health\?new=1&title=Checkup&type=vet_visit&/);
		for (const r of [
			{ ...base, type: 'other' as const },
			{ ...base, type: 'medication' as const },
			{ ...base, type: 'medication' as const, medicationId: 'm1' },
			{ ...base, medicationId: 'm1' }
		])
			expect(reminderLogEventUrl(r)).toBeNull();
	});
	it('carries the due time and reminder id', () => {
		const url = reminderLogEventUrl(base);
		expect(url).toBe(
			'/c1/health?new=1&title=Checkup&type=vet_visit&at=2026-06-10T14%3A30%3A00.000Z&reminder=r1'
		);
	});
	it('omits at and reminder when not given', () => {
		const url = healthEventPrefillUrl('c1', { title: 'Checkup', description: null });
		expect(url).toBe('/c1/health?new=1&title=Checkup');
	});
});

describe('prefillAtValue', () => {
	it('uses the due time when it has passed', () => {
		expect(prefillAtValue('2026-06-10T14:30:00.000Z', new Date('2026-06-11T09:00:00Z'))).toBe(
			localDatetimeValue(new Date('2026-06-10T14:30:00Z'))
		);
	});
	it('uses now for an early completion', () => {
		const now = new Date('2026-12-20T09:00:00Z');
		expect(prefillAtValue('2027-01-15T10:00:00.000Z', now)).toBe(localDatetimeValue(now));
	});
	it('ignores bad input', () => {
		for (const raw of [null, '', 'nope']) expect(prefillAtValue(raw)).toBe('');
	});
});
