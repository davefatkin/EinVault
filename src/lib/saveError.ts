import type { MessageKey } from '#lib/i18n/index.js';

/**
 * The message for a save that came back as an error instead of a result.
 * A status that says nothing was saved names its reason. After any other, or
 * no answer at all, the save may have gone through, which `unconfirmed` says.
 */
export function saveErrorKey(status: number | undefined, unconfirmed: MessageKey): MessageKey {
	if (status === 401 || status === 403) return 'error.expenseSaveSignedOut';
	if (status === 413) return 'error.expenseFileTooLarge';
	return unconfirmed;
}
