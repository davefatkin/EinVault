import { fail, type ActionFailure } from '@sveltejs/kit';
import { t, type Locale, type MessageKey } from '#lib/i18n/index.js';
import { db } from '#lib/server/db/index.js';
import {
	discardStored,
	insertDocumentRow,
	preparePaperless,
	prepareUpload,
	storePrepared,
	type StoredDocument
} from '#lib/server/documents.js';
import { MAX_DOCUMENTS_PER_COMPANION, UPLOAD_MAX_MB } from '#lib/server/env.js';
import type { Tx } from '#lib/server/db/tx.js';

/** A receipt stored before its transaction, waiting for its document row. */
export interface StagedReceipt {
	stored: StoredDocument;
	originalName: string | null;
	companionId: string;
}

/** Whether the form carries a receipt: a non-empty file (an empty input still posts one) or a Paperless pick. */
function receiptFile(data: FormData): File | null {
	const file = data.get('receipt');
	return file instanceof File && file.size > 0 ? file : null;
}

export function hasReceipt(data: FormData): boolean {
	return receiptFile(data) !== null || String(data.get('paperlessId') ?? '').trim() !== '';
}

/**
 * Store the posted receipt (a `receipt` file or a `paperlessId`) under
 * `companionId`, before any transaction. `receipt` is null when none was
 * posted. Callers discard it on every failure after this.
 */
export async function stageReceipt(
	data: FormData,
	companionId: string,
	locale: Locale,
	failKey: MessageKey
): Promise<{ receipt: StagedReceipt | null } | { status: number; error: string }> {
	const upload = receiptFile(data);
	const paperlessId = String(data.get('paperlessId') ?? '').trim();
	try {
		if (upload) {
			const prep = await prepareUpload(upload);
			if (!prep.ok)
				return {
					status: 400,
					error:
						prep.error === 'tooLarge'
							? t(locale, 'error.fileTooLarge', { max: UPLOAD_MAX_MB })
							: t(locale, 'error.invalidFileType')
				};
			const stored = await storePrepared(companionId, prep.prepared);
			return { receipt: { stored, originalName: prep.prepared.originalName, companionId } };
		}
		if (paperlessId) {
			const prep = await preparePaperless(paperlessId);
			if (!prep.ok)
				return {
					status: 400,
					error: t(
						locale,
						prep.error === 'invalidType' ? 'error.invalidFileType' : 'error.notFound'
					)
				};
			return { receipt: { stored: prep.stored, originalName: null, companionId } };
		}
		return { receipt: null };
	} catch (err) {
		console.error('[receipts] receipt storage failed:', err);
		return { status: 502, error: t(locale, failKey) };
	}
}

/**
 * The staged receipt's document row, in the caller's transaction. Returns
 * the document id, or 'capReached' with nothing written.
 */
export function insertReceipt(
	tx: Tx,
	receipt: StagedReceipt,
	p: { title: string; date: string; uploadedBy: string }
): string | 'capReached' {
	const inserted = insertDocumentRow(tx, receipt.companionId, receipt.stored, {
		title: p.title,
		category: 'receipt',
		documentDate: p.date,
		healthEventId: null,
		originalName: receipt.originalName,
		uploadedBy: p.uploadedBy
	});
	if (inserted === 'capReached') return 'capReached';
	// A Paperless document already on this pet is linked, not imported twice.
	return inserted === 'inserted' ? receipt.stored.id : inserted.existingId;
}

/** The title of a receipt's document, from what it was for. */
export const receiptTitle = (locale: Locale, name: string) =>
	t(locale, 'page.supplies.receiptTitle', { name }).slice(0, 255);

/**
 * Thrown by a `write` that finds something the user has to fix: it rolls back
 * and answers with this message, and isn't logged as a server error.
 */
export class SaveRefused extends Error {
	constructor(
		readonly status: number,
		readonly key: MessageKey
	) {
		super(key);
	}
}

/**
 * Run `write` (the receipt row and what it belongs to) in one transaction. A
 * throw or the document cap removes the stored receipt and becomes a failure.
 */
export async function commitWithReceipt<T>(
	receipt: StagedReceipt | null,
	locale: Locale,
	failKey: MessageKey,
	extra: Record<string, unknown>,
	write: (tx: Tx) => T | 'capReached'
): Promise<
	{ ok: true; value: T } | { ok: false; failure: ActionFailure<Record<string, unknown>> }
> {
	let outcome: T | 'capReached';
	try {
		outcome = db.transaction(write, { behavior: 'immediate' });
	} catch (err) {
		const refused = err instanceof SaveRefused ? err : null;
		if (!refused) console.error(`[receipts] save failed (${failKey}):`, err);
		if (receipt) await discardStored(receipt.stored);
		return {
			ok: false,
			failure: fail(refused?.status ?? 400, {
				error: t(locale, refused?.key ?? failKey),
				...extra
			})
		};
	}
	if (outcome === 'capReached') {
		if (receipt) await discardStored(receipt.stored);
		return {
			ok: false,
			failure: fail(400, {
				error: t(locale, 'error.maxDocumentsExceeded', { max: MAX_DOCUMENTS_PER_COMPANION }),
				...extra
			})
		};
	}
	return { ok: true, value: outcome };
}
