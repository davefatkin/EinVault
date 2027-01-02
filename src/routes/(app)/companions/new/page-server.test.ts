import { describe, it, expect } from 'vitest';
import { MAX_NOTE_LEN } from '#lib/textLimits.js';
import { actions } from './+page.server';

describe('new companion (route action)', () => {
	function event(formEntries: [string, string][]) {
		const form = new FormData();
		for (const [k, v] of formEntries) form.append(k, v);
		return {
			request: { formData: async () => form },
			locals: { user: { id: 'nc-member', role: 'member' as const }, locale: 'en' as const }
		} as unknown as Parameters<typeof actions.default>[0];
	}

	it('echoes species and weight unit back when the name is missing', async () => {
		const result = await actions.default(
			event([
				['name', ''],
				['species', 'cat'],
				['weightUnit', 'kg']
			])
		);
		expect(result).toMatchObject({ status: 400, data: { species: 'cat', weightUnit: 'kg' } });
	});

	it('echoes null for a missing species and keeps the posted unit', async () => {
		const result = await actions.default(
			event([
				['name', 'Nameless'],
				['weightUnit', 'oz']
			])
		);
		expect(result).toMatchObject({
			status: 400,
			data: { name: 'Nameless', species: null, weightUnit: 'oz' }
		});
	});

	it('refuses a bio over the limit and keeps what was typed', async () => {
		const bio = 'x'.repeat(MAX_NOTE_LEN + 1);
		const result = await actions.default(
			event([
				['name', 'Wordy'],
				['species', 'dog'],
				['bio', bio]
			])
		);
		expect(result).toMatchObject({
			status: 400,
			data: {
				error: `Bio / notes: Too long (max ${MAX_NOTE_LEN} characters).`,
				name: 'Wordy',
				bio
			}
		});
	});

	it('rejects a future dob and echoes the date fields', async () => {
		const result = await actions.default(
			event([
				['name', 'Future'],
				['species', 'dog'],
				['dob', '2999-01-01'],
				['dobApproximate', 'on'],
				['homecomingDate', '2020-01-01']
			])
		);
		expect(result).toMatchObject({
			status: 400,
			data: { dob: '2999-01-01', dobApproximate: true, homecomingDate: '2020-01-01' }
		});
	});
});
