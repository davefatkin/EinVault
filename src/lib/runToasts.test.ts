import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { QuickLogItemView } from '#lib/quickLogItems.js';

const addToast = vi.fn();
const deserialize = vi.fn();
const invalidateAll = vi.fn();
const pageState = { data: { reminderUndoSeconds: 10 } };

vi.mock('$app/forms', () => ({ deserialize }));
vi.mock('$app/navigation', () => ({ invalidateAll }));
vi.mock('$app/state', () => ({ page: pageState }));
vi.mock('#lib/components/ui/toast/index.js', () => ({ addToast }));

const { toastQuickLogRun, toastDoseGiven } = await import('./runToasts');

const items: QuickLogItemView[] = [
	{
		id: 'i1',
		position: 0,
		kind: 'activity',
		type: 'meal',
		subtypes: [],
		durationMinutes: null,
		note: null,
		customActivityId: null,
		customActivity: null
	},
	{
		id: 'i2',
		position: 1,
		kind: 'activity',
		type: 'walk',
		subtypes: [],
		durationMinutes: 30,
		note: null,
		customActivityId: null,
		customActivity: null
	},
	{
		id: 'i3',
		position: 2,
		kind: 'dose',
		medicationId: 'm1',
		medicationName: 'Apoquel',
		companionId: 'c1'
	}
];

const run = (over: Partial<Parameters<typeof toastQuickLogRun>[0]['run']> = {}) => ({
	eventIds: ['e1', 'e2'],
	doses: [{ doseId: 'd1', medicationId: 'm1', companionId: 'c1', completedReminderId: null }],
	skipped: [],
	...over
});

function toast(r: ReturnType<typeof run>) {
	toastQuickLogRun({
		locale: 'en',
		name: 'Morning',
		items: [...items],
		run: r,
		undoAction: '?/undoQuickLog'
	});
	return addToast.mock.calls.at(-1)![0];
}

describe('toastQuickLogRun', () => {
	beforeEach(() => {
		addToast.mockClear();
		pageState.data.reminderUndoSeconds = 10;
		vi.stubGlobal('location', { href: 'http://localhost/c1' });
	});

	it('lists what was logged under the name, with Undo for the window', () => {
		const t = toast(run());
		expect(t.title).toBe('Morning logged');
		expect(t.description).toBe('Meal, Walk (30 min), Apoquel given');
		expect(t.durationMs).toBe(10_000);
		expect(typeof t.onUndo).toBe('function');
		// Saved work: Esc dismisses instead of undoing, and there's an X.
		expect(t.escapeUndoes).toBe(false);
		expect(t.dismissLabel).toBe('Dismiss');
	});

	it('names a custom activity item by its own name', () => {
		const custom: QuickLogItemView = {
			id: 'i4',
			position: 3,
			kind: 'activity',
			type: 'other',
			subtypes: [],
			durationMinutes: null,
			note: null,
			customActivityId: 'ca1',
			customActivity: { name: 'Scent work', icon: '👃', hasDuration: false }
		};
		toastQuickLogRun({
			locale: 'en',
			name: 'Morning',
			items: [custom],
			run: run({ doses: [] }),
			undoAction: '?/undoQuickLog'
		});
		expect(addToast.mock.calls.at(-1)![0].description).toBe('Scent work');
	});

	it('adds a line for a skipped dose', () => {
		const t = toast(run({ doses: [], skipped: [{ itemId: 'i3', reason: 'alreadyGiven' }] }));
		expect(t.title).toBe('Morning logged');
		expect(t.description).toBe('Meal, Walk (30 min)\nApoquel skipped: already given');
	});

	it('leads with the skip when nothing was done, and offers no Undo', () => {
		const t = toast(
			run({
				eventIds: [],
				doses: [],
				skipped: [
					{ itemId: 'i1', reason: 'speciesNotAllowed' },
					{ itemId: 'i2', reason: 'speciesNotAllowed' },
					{ itemId: 'i3', reason: 'ended' }
				]
			})
		);
		expect(t.title).toBe('Meal skipped');
		expect(t.description).toBe('Walk (30 min) skipped\nApoquel skipped: medication ended');
		expect(t.onUndo).toBeUndefined();
	});

	it('has no Undo when the window is 0', () => {
		pageState.data.reminderUndoSeconds = 0;
		const t = toast(run());
		expect(t.onUndo).toBeUndefined();
		expect(t.durationMs).toBe(4000);
	});
});

describe('undo outcome', () => {
	beforeEach(() => {
		addToast.mockClear();
		invalidateAll.mockClear();
		pageState.data.reminderUndoSeconds = 10;
		vi.stubGlobal('location', { href: 'http://localhost/c1' });
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response(''))
		);
	});

	async function undoWith(data: Record<string, unknown>, raise: () => void) {
		deserialize.mockReturnValueOnce({ type: 'success', status: 200, data });
		raise();
		const raised = addToast.mock.calls.at(-1)![0];
		expect(raised.escapeUndoes).toBe(false);
		raised.onUndo();
		await vi.waitFor(() => expect(invalidateAll).toHaveBeenCalled());
		return addToast.mock.calls.at(-1)![0];
	}
	const runToast = () => toast(run());
	const givenToast = () =>
		toastDoseGiven({
			locale: 'en',
			name: 'Apoquel',
			doseId: 'd1',
			completedReminderId: null,
			undoAction: '?/undoDose'
		});
	const tooLate = 'Too late to undo. Remove it from the history instead.';

	it('says Undone when the run was reversed', async () => {
		expect((await undoWith({ quickLogUndone: 3 }, runToast)).title).toBe('Undone');
	});

	it('says too late when nothing of the run was undone', async () => {
		expect((await undoWith({ quickLogUndone: 0 }, runToast)).title).toBe(tooLate);
	});

	it('says Undone when the dose was removed', async () => {
		expect((await undoWith({ doseUndone: true }, givenToast)).title).toBe('Undone');
	});

	it('says too late when the dose was not removed', async () => {
		expect((await undoWith({ doseUndone: false }, givenToast)).title).toBe(tooLate);
	});
});
