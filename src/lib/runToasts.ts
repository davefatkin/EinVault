import { deserialize } from '$app/forms';
import { invalidateAll } from '$app/navigation';
import { page } from '$app/state';
import { addToast } from '#lib/components/ui/toast/index.js';
import { t, type Locale, type MessageKey } from '#lib/i18n/index.js';
import { activityItemLabel } from '#lib/i18n/labels.js';
import type { QuickLogItemView, QuickLogRun } from '#lib/quickLogItems.js';

// Toasts for work that is already saved: a quick log run or a dose Given.
// Undo reverses it with a follow-up POST to the page's undo action, for as
// long as the user's undo window lasts (0 = no Undo).

const CONFIRM_MS = 4000;

function undoWindowMs(): number {
	return Math.max(0, Number(page.data.reminderUndoSeconds ?? 0)) * 1000;
}

async function postUndo(locale: Locale, url: URL, fields: Record<string, string>) {
	const body = new FormData();
	for (const [key, value] of Object.entries(fields)) body.set(key, value);
	let failure: string | null = null;
	try {
		const res = await fetch(url, {
			method: 'POST',
			body,
			headers: { 'x-sveltekit-action': 'true' }
		});
		const result = deserialize(await res.text());
		if (result.type === 'failure') {
			const data = (result.data ?? {}) as { error?: unknown; quickLogError?: unknown };
			failure = String(data.error ?? data.quickLogError ?? t(locale, 'media.actionFailed'));
		} else if (result.type !== 'success') {
			failure = t(locale, 'media.actionFailed');
		} else {
			// A success with nothing reversed: the grace period ran out.
			const data = (result.data ?? {}) as { quickLogUndone?: unknown; doseUndone?: unknown };
			if (data.quickLogUndone === 0 || data.doseUndone === false) {
				failure = t(locale, 'common.undoTooLate');
			}
		}
	} catch {
		failure = t(locale, 'media.actionFailed');
	}
	addToast(
		failure
			? { id: 'undo-error', title: failure, durationMs: 6000 }
			: { title: t(locale, 'common.undone'), durationMs: 3000 }
	);
	await invalidateAll();
}

// The work is saved and Undo writes again, so Esc only dismisses (with an X).
function savedToastOptions(locale: Locale) {
	return {
		undoLabel: t(locale, 'common.reminder.toastUndoLabel'),
		dismissLabel: t(locale, 'common.reminder.toastDismiss'),
		escapeUndoes: false
	};
}

// Resolved now: the toast can outlive the page it was raised on.
const absolute = (action: string) => new URL(action, location.href);

const SKIP_KEYS: Partial<Record<QuickLogRun['skipped'][number]['reason'], MessageKey>> = {
	alreadyGiven: 'quickLog.skipped.alreadyGiven',
	ended: 'quickLog.skipped.ended',
	beforeStart: 'quickLog.skipped.beforeStart'
};

/** After a quick log run: what was logged, what was skipped, and Undo. */
export function toastQuickLogRun(opts: {
	locale: Locale;
	name: string;
	items: QuickLogItemView[];
	run: QuickLogRun;
	undoAction: string;
}) {
	const { locale, name, items, run } = opts;
	const skippedBy = new Map(run.skipped.map((s) => [s.itemId, s.reason]));
	const done: string[] = [];
	const skips: string[] = [];
	for (const item of items) {
		const label = item.kind === 'activity' ? activityItemLabel(locale, item) : item.medicationName;
		const reason = skippedBy.get(item.id);
		const gaveDose =
			item.kind === 'dose' && run.doses.some((d) => d.medicationId === item.medicationId);
		if (reason && !gaveDose) {
			skips.push(t(locale, SKIP_KEYS[reason] ?? 'quickLog.skipped.other', { name: label }));
		} else {
			done.push(
				item.kind === 'activity'
					? label
					: t(locale, 'quickLog.itemMedicationGiven', { name: label })
			);
		}
	}
	const lines = done.length > 0 ? [done.join(', '), ...skips] : skips;
	const title = done.length > 0 ? t(locale, 'quickLog.logged', { name }) : (lines.shift() ?? name);

	const windowMs = undoWindowMs();
	const canUndo = windowMs > 0 && (run.eventIds.length > 0 || run.doses.length > 0);
	const url = absolute(opts.undoAction);
	addToast({
		title,
		description: lines.length > 0 ? lines.join('\n') : undefined,
		durationMs: canUndo ? windowMs : CONFIRM_MS,
		onUndo: canUndo ? () => void postUndo(locale, url, { run: JSON.stringify(run) }) : undefined,
		...savedToastOptions(locale)
	});
}

/** After Given: "Apoquel given" with Undo for the dose it wrote. */
export function toastDoseGiven(opts: {
	locale: Locale;
	name: string;
	doseId: string;
	completedReminderId: string | null;
	undoAction: string;
}) {
	const { locale } = opts;
	const windowMs = undoWindowMs();
	const url = absolute(opts.undoAction);
	addToast({
		title: t(locale, 'quickLog.itemMedicationGiven', { name: opts.name }),
		durationMs: windowMs > 0 ? windowMs : CONFIRM_MS,
		onUndo:
			windowMs > 0
				? () =>
						void postUndo(locale, url, {
							doseId: opts.doseId,
							completedReminderId: opts.completedReminderId ?? ''
						})
				: undefined,
		...savedToastOptions(locale)
	});
}
