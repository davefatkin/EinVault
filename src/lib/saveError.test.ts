import { describe, it, expect } from 'vitest';
import { saveErrorKey } from './saveError';

describe('saveErrorKey', () => {
	it('names the reason when the status says nothing was saved', () => {
		expect(saveErrorKey(401, 'error.purchaseSaveUnconfirmed')).toBe('error.expenseSaveSignedOut');
		expect(saveErrorKey(403, 'error.purchaseSaveUnconfirmed')).toBe('error.expenseSaveSignedOut');
		expect(saveErrorKey(413, 'error.purchaseSaveUnconfirmed')).toBe('error.expenseFileTooLarge');
	});

	it('gives the form’s own message when the save may have gone through', () => {
		expect(saveErrorKey(500, 'error.purchaseSaveUnconfirmed')).toBe(
			'error.purchaseSaveUnconfirmed'
		);
		expect(saveErrorKey(undefined, 'error.expenseSaveUnconfirmed')).toBe(
			'error.expenseSaveUnconfirmed'
		);
	});
});
