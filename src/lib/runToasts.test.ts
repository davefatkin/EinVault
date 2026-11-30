import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { QuickLogItemView } from '#lib/quickLogItems.js';

const addToast = vi.fn();
const pageState = { data: { reminderUndoSeconds: 10 } };

vi.mock('$app/forms', () => ({ deserialize: vi.fn() }));
vi.mock('$app/navigation', () => ({ invalidateAll: vi.fn() }));
vi.mock('$app/state', () => ({ page: pageState }));
vi.mock('#lib/components/ui/toast/index.js', () => ({ addToast }));

const { toastQuickLogRun } = await import('./runToasts');

const items: QuickLogItemView[] = [
	{
		id: 'i1',
		position: 0,
		kind: 'activity',
		type: 'meal',
		subtypes: [],
		durationMinutes: null,
		note: null
	},
	{
		id: 'i2',
		position: 1,
		kind: 'activity',
		type: 'walk',
		subtypes: [],
		durationMinutes: 30,
		note: null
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
