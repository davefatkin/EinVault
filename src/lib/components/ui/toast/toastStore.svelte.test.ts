import { describe, it, expect, vi, afterEach } from 'vitest';
import { addToast, escapeToast, removeToast, toasts } from './toastStore.svelte';

describe('escapeToast', () => {
	afterEach(() => {
		for (const t of [...toasts]) removeToast(t.id);
	});

	it('cancels a pending action by default (Esc means Undo)', () => {
		const onUndo = vi.fn();
		const id = addToast({ title: 'Done', durationMs: 0, onUndo });
		expect(toasts.find((t) => t.id === id)?.escapeUndoes).toBe(true);
		escapeToast(id);
		expect(onUndo).toHaveBeenCalledOnce();
		expect(toasts.some((t) => t.id === id)).toBe(false);
	});

	it('only dismisses when the toast opts out of Esc undo', () => {
		const onUndo = vi.fn();
		const id = addToast({ title: 'Saved', durationMs: 0, onUndo, escapeUndoes: false });
		escapeToast(id);
		expect(onUndo).not.toHaveBeenCalled();
		expect(toasts.some((t) => t.id === id)).toBe(false);
	});

	it('dismisses a toast with no Undo', () => {
		const id = addToast({ title: 'Note', durationMs: 0 });
		escapeToast(id);
		expect(toasts.some((t) => t.id === id)).toBe(false);
	});
});
