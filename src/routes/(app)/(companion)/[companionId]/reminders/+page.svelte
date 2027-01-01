<script lang="ts">
	import type { PageData, ActionData } from './$types';
	import { enhance } from '$app/forms';
	import LocalTime from '#lib/components/LocalTime.svelte';
	import ByLine from '#lib/components/ByLine.svelte';
	import MarkdownTextarea from '#lib/components/MarkdownTextarea.svelte';
	import { renderMarkdown } from '#lib/markdown.js';
	import { Card, CardContent } from '#lib/components/ui/card/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Alert, AlertDescription } from '#lib/components/ui/alert/index.js';
	import { Select } from '#lib/components/ui/select/index.js';
	import { Separator } from '#lib/components/ui/separator/index.js';
	import { Plus, Pencil, Trash2, RotateCcw, X, Bell, ArrowUp, ArrowDown } from '@lucide/svelte';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import ConfirmDialog from '#lib/components/ConfirmDialog.svelte';
	import { tick } from 'svelte';
	import { page } from '$app/state';
	import { stripUrlParams } from '#lib/stripUrlParams.js';
	import { localDatetimes } from '#lib/actions/localDatetimes.js';
	import { t, tp, getLocale } from '#lib/i18n/index.js';
	import { reminderTypeOptions, reminderTypeLabel } from '#lib/i18n/labels.js';
	import { createPendingDismissals } from '#lib/pendingDismiss.svelte.js';
	import { registerDismissForm } from '#lib/actions/registerDismissForm.js';
	import { clearSubmittingFlag } from '#lib/clearSubmittingFlag.js';
	import LeadDaysPicker from '#lib/components/reminders/LeadDaysPicker.svelte';
	import { formatLeadDays, parseLeadDays } from '#lib/reminderLeadTimes.js';
	import RecurrenceEditor from '#lib/components/reminders/RecurrenceEditor.svelte';
	import ReminderCompleteButtons from '#lib/components/reminders/ReminderCompleteButtons.svelte';
	import ReminderMedicationField from '#lib/components/reminders/ReminderMedicationField.svelte';
	import DoseDoneNote from '#lib/components/medications/DoseDoneNote.svelte';
	import { doseSupplyOf } from '#lib/medications.js';
	import MedicationLinkChip from '#lib/components/medications/MedicationLinkChip.svelte';
	import { formatRecurrence } from '#lib/reminderRecurrence.js';
	import { reminderAllowsLogEvent } from '#lib/health.js';
	import { reminderBuckets } from '#lib/reminderBuckets.js';

	let { data, form }: { data: PageData; form: ActionData } = $props();
	const locale = getLocale();
	let showForm = $state(false);
	let submitting = $state(false);
	let addLeads = $state<number[]>([]);
	let addRecurrence = $state<{ unit: 'day' | 'week' | 'month' | 'year'; interval: number } | null>(
		null
	);
	let editLeads = $state<number[]>([]);
	let editRecurrence = $state<{
		unit: 'day' | 'week' | 'month' | 'year';
		interval: number;
	} | null>(null);

	const REMINDER_TYPES = reminderTypeOptions(locale);
	const REMINDER_TYPE_VALUES = REMINDER_TYPES.map((t) => t.value);

	// Add-form prefill, populated when the page is opened with ?new=1 and
	// optional title/type/description params (used by the "+ Add Reminder"
	// CTA on the health events page). Empty strings mean "no prefill". The
	// Select falls back to the browser's first-option default.
	let prefillTitle = $state('');
	let prefillType = $state('');
	let prefillDescription = $state('');
	// Set when "Add a dose reminder" opened the form: saving links the reminder
	// to that medication and returns to its page.
	let prefillMedicationId = $state('');
	// One-shot guard: prevents the ?new=1 effect from re-firing when the form
	// closes, even before stripUrlParams has removed the params.
	let prefillApplied = $state(false);
	// Live type of each form, so the medication picker can follow it.
	let addType = $state(REMINDER_TYPES[0].value as string);
	let editType = $state('');

	function resetPrefill() {
		addLeads = [];
		addRecurrence = null;
		prefillTitle = '';
		prefillType = '';
		prefillDescription = '';
		prefillMedicationId = '';
		addType = REMINDER_TYPES[0].value;
	}

	let active = $derived(data.reminders.filter((r) => !r.completedAt));
	let completed = $derived(data.reminders.filter((r) => r.completedAt));

	// Completed reminders sort. Defaults to most-recently-completed first; the
	// server loads reminders by due date, which is rarely the order you want when
	// reviewing what was just done.
	type CompletedSort = 'created' | 'due' | 'completed';
	let completedSort = $state<CompletedSort>('completed');
	let completedSortDir = $state<'asc' | 'desc'>('desc');
	let completedSorted = $derived(
		[...completed].sort((a, b) => {
			const at = (r: (typeof completed)[number]) => {
				const d =
					completedSort === 'due'
						? r.dueAt
						: completedSort === 'completed'
							? r.completedAt
							: r.createdAt;
				return d ? new Date(d).getTime() : 0;
			};
			const diff = at(a) - at(b);
			return completedSortDir === 'asc' ? diff : -diff;
		})
	);
	let buckets = $derived(
		reminderBuckets(
			active.map((r) => ({ ...r, dueAt: new Date(r.dueAt) })),
			new Date()
		)
	);

	function isOverdue(dueAt: Date | string) {
		return new Date(dueAt) < new Date();
	}

	function localDatetimeISO(d: Date | string) {
		const dt = new Date(d);
		const p = (n: number) => String(n).padStart(2, '0');
		return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}T${p(dt.getHours())}:${p(dt.getMinutes())}`;
	}

	let editingId = $state<string | null>(null);

	// The forms can be far below the message.
	let errorAlertEl = $state<HTMLElement | null>(null);
	$effect(() => {
		if (form?.error) errorAlertEl?.scrollIntoView({ behavior: 'smooth', block: 'center' });
	});

	// Open the edit form once per `?edit=` deep link. The guard is load-bearing:
	// without it, saving re-runs the load (new `data.reminders`), the effect
	// re-fires while `edit` is still in the URL, and the form pops back open.
	// Stripping the param keeps a reload from reopening it too.
	let lastEditDeepLink = '';
	$effect(() => {
		const editId = page.url.searchParams.get('edit');
		if (!editId || editId === lastEditDeepLink || !data.reminders.length) return;
		lastEditDeepLink = editId;
		const match = data.reminders.find((r) => r.id === editId);
		if (match) {
			tick().then(() => startEdit(match));
		}
		tick().then(() => stripUrlParams('edit'));
	});

	$effect(() => {
		if (prefillApplied) return;
		const params = page.url.searchParams;
		if (params.get('new') !== '1') return;
		// `edit` takes priority if somehow both are set.
		if (params.get('edit')) return;

		prefillTitle = (params.get('title') ?? '').slice(0, 200);
		const rawType = params.get('type') ?? '';
		prefillType = (REMINDER_TYPE_VALUES as string[]).includes(rawType) ? rawType : '';
		if (prefillType) addType = prefillType;
		prefillDescription = (params.get('description') ?? '').slice(0, 2000);
		prefillMedicationId = (params.get('medicationId') ?? '').slice(0, 64);

		showForm = true;
		prefillApplied = true;
		// Strip the query so a reload doesn't re-open the form with stale values.
		tick().then(() => stripUrlParams('new', 'title', 'type', 'description', 'medicationId'));
	});

	// Re-fires for a different reminder/companion (page component is reused
	// across companion navigations), idempotent for the same one.
	let lastDeepLinkId = '';
	$effect(() => {
		const detailId = page.url.searchParams.get('detail');
		if (!detailId || detailId === lastDeepLinkId) return;
		lastDeepLinkId = detailId;
		const match = data.reminders.find((r) => r.id === detailId);
		if (match) openDetail(match);
		tick().then(() => stripUrlParams('detail'));
	});

	function startEdit(reminder: (typeof data.reminders)[0]) {
		editLeads = parseLeadDays(reminder.notifyLeadDays);
		editRecurrence =
			reminder.isRecurring && reminder.recurrenceUnit && reminder.recurrenceInterval
				? { unit: reminder.recurrenceUnit, interval: reminder.recurrenceInterval }
				: null;
		editType = reminder.type;
		editingId = reminder.id;
	}

	const TYPE_ICONS = REMINDER_TYPES.reduce(
		(acc, t) => ({ ...acc, [t.value]: t.icon }),
		{} as Record<string, string>
	);

	let confirmOpen = $state(false);
	let deleteReminderId = $state('');
	let deleteReminderForm = $state<HTMLFormElement | null>(null);

	// Pending reminder dismissals
	const undoDelayMs = $derived((data.reminderUndoSeconds ?? 0) * 1000);
	const pendingDismiss = createPendingDismissals(
		() => locale,
		() => undoDelayMs
	);
	const dismissFormRegistry = new Map<string, HTMLFormElement>();
	const skipFormRegistry = new Map<string, HTMLFormElement>();

	$effect(() => () => pendingDismiss.cleanup());

	function submitWithAndEvent(reminderId: string) {
		const form = dismissFormRegistry.get(reminderId);
		if (!form) {
			console.warn('Reminder dismiss form not found for', reminderId);
			return;
		}
		pendingDismiss.commitWithEvent(reminderId, form);
	}

	function handleWindowKey(e: KeyboardEvent) {
		if (e.key === 'Escape' && selected) {
			closeDetail();
		}
	}

	// Detail modal
	let selected = $state<(typeof data.reminders)[0] | null>(null);
	let dialogEl = $state<HTMLElement | null>(null);

	async function openDetail(reminder: (typeof data.reminders)[0]) {
		selected = reminder;
		await tick();
		dialogEl?.focus();
	}

	function closeDetail() {
		selected = null;
	}

	function trapFocus(e: KeyboardEvent) {
		if (!dialogEl) return;
		const focusable = Array.from(
			dialogEl.querySelectorAll<HTMLElement>(
				'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
			)
		).filter((el) => !el.hasAttribute('disabled'));
		if (!focusable.length) return;
		const first = focusable[0];
		const last = focusable[focusable.length - 1];
		if (e.key === 'Tab') {
			if (e.shiftKey) {
				if (document.activeElement === first) {
					e.preventDefault();
					last.focus();
				}
			} else {
				if (document.activeElement === last) {
					e.preventDefault();
					first.focus();
				}
			}
		}
		if (e.key === 'Escape') closeDetail();
	}
</script>

<svelte:head>
	<title>{t(locale, 'page.reminders.title')} | {data.companion.name} | EinVault</title>
</svelte:head>

<svelte:window onkeydown={handleWindowKey} />

<!-- Detail modal -->
{#if selected}
	{@const r = selected}
	{@const overdue = isOverdue(r.dueAt)}
	<div class="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-4 sm:p-6">
		<button
			tabindex="-1"
			class="absolute inset-0 bg-black/50 backdrop-blur-sm"
			aria-label={t(locale, 'aria.closeDialog')}
			onclick={closeDetail}
		></button>
		<div
			bind:this={dialogEl}
			role="dialog"
			aria-modal="true"
			aria-labelledby="reminder-detail-title"
			tabindex="-1"
			onkeydown={trapFocus}
			class="relative z-10 w-full max-w-md rounded-xl border bg-card text-card-foreground shadow-xl focus:outline-none
				animate-in fade-in-0 zoom-in-95 slide-in-from-bottom-4 sm:slide-in-from-bottom-0 duration-200"
		>
			<div class="flex items-center justify-between px-5 pt-5 pb-3">
				<h2 id="reminder-detail-title" class="font-semibold text-base text-foreground">
					{r.title}
				</h2>
				<button
					onclick={closeDetail}
					aria-label={t(locale, 'aria.close')}
					class="rounded-md p-1 text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
				>
					<X class="h-4 w-4" />
				</button>
			</div>

			<Separator />

			<div class="px-5 py-4 space-y-3 text-sm">
				<div class="flex items-center gap-3">
					<span class="w-20 shrink-0 text-xs font-medium text-muted-foreground">
						{t(locale, 'page.reminders.detailType')}
					</span>
					<Badge variant="coral" class="capitalize">{reminderTypeLabel(locale, r.type)}</Badge>
				</div>
				<div class="flex items-center gap-3">
					<span class="w-20 shrink-0 text-xs font-medium text-muted-foreground">
						{t(locale, 'page.reminders.detailDue')}
					</span>
					<span class={overdue ? 'text-coral' : 'text-foreground'}>
						<LocalTime date={r.dueAt} format="datetime" />
					</span>
					{#if overdue}<Badge variant="coral" class="ml-1">
							{t(locale, 'page.reminders.overdue')}
						</Badge>{/if}
				</div>
				{#if r.medication}
					<div class="flex items-center gap-3">
						<span class="w-20 shrink-0 text-xs font-medium text-muted-foreground">
							{t(locale, 'page.reminders.detailMedication')}
						</span>
						<MedicationLinkChip
							name={r.medication.name}
							href="/{data.companion.id}/medications/{r.medication.id}"
						/>
					</div>
					<DoseDoneNote supply={doseSupplyOf(r.medication)} />
				{/if}
				{#if r.isRecurring}
					<div class="flex items-center gap-3">
						<span class="w-20 shrink-0 text-xs font-medium text-muted-foreground">
							{t(locale, 'page.reminders.detailRepeats')}
						</span>
						<span class="text-foreground">{formatRecurrence(r, locale, 'full')}</span>
					</div>
				{/if}
				{#if parseLeadDays(r.notifyLeadDays).length}
					<p class="text-foreground">{formatLeadDays(locale, parseLeadDays(r.notifyLeadDays))}</p>
				{/if}
				{#if r.description}
					<div class="pt-1">
						<p class="text-xs font-medium text-muted-foreground mb-1">
							{t(locale, 'page.reminders.detailNotes')}
						</p>
						<div class="prose prose-sm dark:prose-invert max-w-none">
							{@html renderMarkdown(r.description)}
						</div>
					</div>
				{/if}
				<ByLine user={r.logger} />
			</div>

			<Separator />

			{#if data.companion.isActive !== false}
				{@const allowLogEvent = reminderAllowsLogEvent(r)}
				<div class="flex gap-2 px-5 py-4">
					<Button
						type="button"
						variant="soft"
						size="icon-sm"
						aria-label={t(locale, 'common.edit')}
						title={t(locale, 'common.edit')}
						onclick={() => {
							if (selected) {
								const item = selected;
								closeDetail();
								startEdit(item);
							}
						}}
					>
						<Pencil class="h-4 w-4" />
					</Button>
					<ReminderCompleteButtons
						doseOf={r.medication?.name}
						{allowLogEvent}
						isRecurring={r.isRecurring}
						onDone={() => {
							const item = r;
							const form = dismissFormRegistry.get(item.id);
							if (!form) return;
							closeDetail();
							pendingDismiss.queue(item.id, form, item.title, { allowLogEvent });
						}}
						onDoneAndLog={() => {
							const item = r;
							closeDetail();
							submitWithAndEvent(item.id);
						}}
						onSkip={() => {
							const item = r;
							const form = skipFormRegistry.get(item.id);
							if (!form) return;
							closeDetail();
							pendingDismiss.queue(`skip-${item.id}`, form, item.title, { kind: 'skip' });
						}}
					/>
					<Button
						type="button"
						variant="softDestructive"
						size="icon-sm"
						aria-label={t(locale, 'common.delete')}
						title={t(locale, 'common.delete')}
						onclick={() => {
							const item = r;
							closeDetail();
							deleteReminderId = item.id;
							confirmOpen = true;
						}}
					>
						<Trash2 class="h-4 w-4" />
					</Button>
				</div>
			{/if}
		</div>
	</div>
{/if}

<div class="space-y-6 pb-20 md:pb-0">
	{#if !data.companion.isActive}
		<div class="rounded-lg bg-muted/50 px-4 py-2.5 text-sm text-muted-foreground mb-4">
			{t(locale, 'page.reminders.archivedNotice', { name: data.companion.name })}
		</div>
	{/if}

	<PageHeader title={t(locale, 'page.reminders.title')} tint="coral">
		{#snippet icon()}<Bell class="h-5 w-5" />{/snippet}
		{#snippet actions()}
			{#if data.companion.isActive !== false}
				<Button
					size="sm"
					onclick={() => {
						showForm = !showForm;
						if (!showForm) resetPrefill();
					}}
				>
					{#if showForm}
						{t(locale, 'common.cancel')}
					{:else}
						<Plus class="h-4 w-4 mr-1.5" />
						{t(locale, 'page.reminders.addReminder')}
					{/if}
				</Button>
			{/if}
		{/snippet}
	</PageHeader>

	{#if form?.error}
		<div bind:this={errorAlertEl}>
			<Alert variant="coral">
				<AlertDescription>{form.error}</AlertDescription>
			</Alert>
		</div>
	{/if}

	{#if showForm}
		<Card class="animate-slide-up">
			<CardContent class="pt-6">
				<h2 class="font-semibold text-foreground mb-4">
					{t(locale, 'page.reminders.newReminderTitle')}
				</h2>
				<form
					method="POST"
					action="?/add"
					use:localDatetimes
					use:enhance={() => {
						submitting = true;
						return async ({ result, update }) => {
							await update();
							submitting = false;
							// A refused save keeps the form, and what was typed in it.
							if (result.type === 'failure') return;
							showForm = false;
							resetPrefill();
						};
					}}
					class="space-y-4"
				>
					{#if prefillMedicationId}
						<input type="hidden" name="returnTo" value="medication" />
					{/if}
					<div class="grid grid-cols-2 gap-4">
						<div class="space-y-1.5 col-span-2 sm:col-span-1">
							<Label for="title">{t(locale, 'page.reminders.labelTitle')}</Label>
							<Input
								id="title"
								name="title"
								type="text"
								placeholder={t(locale, 'page.reminders.placeholderTitle')}
								value={prefillTitle}
								required
								autocomplete="off"
							/>
						</div>
						<div class="space-y-1.5">
							<Label for="type">{t(locale, 'page.reminders.labelType')}</Label>
							<Select id="type" name="type" bind:value={addType}>
								{#each REMINDER_TYPES as rt (rt.value)}
									<option value={rt.value}>
										{rt.icon}
										{rt.label}
									</option>
								{/each}
							</Select>
						</div>
					</div>
					<ReminderMedicationField
						idPrefix="add"
						options={data.medicationOptions}
						type={addType}
						value={prefillMedicationId || null}
						companionId={data.companion.id}
					/>
					<div class="space-y-1.5">
						<Label for="dueAt">{t(locale, 'page.reminders.labelDueDate')}</Label>
						<Input id="dueAt" name="dueAt" type="datetime-local" required autocomplete="off" />
					</div>
					<div class="space-y-1.5">
						<Label for="description">{t(locale, 'page.reminders.labelNotes')}</Label>
						<MarkdownTextarea
							id="description"
							name="description"
							value={prefillDescription}
							placeholder={t(locale, 'page.reminders.placeholderNotes')}
							rows={3}
						/>
					</div>
					<RecurrenceEditor
						userDefault={data.defaultRecurrenceUnit}
						idPrefix="add"
						onRecurrenceChange={(r) => (addRecurrence = r)}
					/>
					<LeadDaysPicker bind:value={addLeads} recurrence={addRecurrence} />

					<div class="flex gap-3">
						<Button type="submit" disabled={submitting}>
							{submitting
								? t(locale, 'page.reminders.savingReminder')
								: t(locale, 'page.reminders.saveReminder')}
						</Button>
						<Button
							type="button"
							variant="outline"
							onclick={() => {
								showForm = false;
								resetPrefill();
							}}
						>
							{t(locale, 'common.cancel')}
						</Button>
					</div>
				</form>
			</CardContent>
		</Card>
	{/if}

	{#if active.length === 0}
		<Card>
			<CardContent class="py-4">
				<EmptyState
					tint="coral"
					title={t(locale, 'page.reminders.noUpcoming')}
					body={t(locale, 'page.reminders.emptyBody')}
				>
					{#snippet icon()}<Bell class="h-5 w-5" />{/snippet}
					{#snippet action()}
						{#if data.companion.isActive !== false}
							<Button onclick={() => (showForm = true)}>
								{t(locale, 'page.reminders.addReminder')}
							</Button>
						{/if}
					{/snippet}
				</EmptyState>
			</CardContent>
		</Card>
	{:else}
		{#snippet reminderCard(reminder: (typeof active)[0])}
			{@const overdue = isOverdue(reminder.dueAt)}
			<Card class="overflow-hidden {overdue ? 'border-coral/40' : ''}">
				{#if editingId === reminder.id}
					<CardContent class="pt-6">
						<form
							method="POST"
							action="?/update"
							use:localDatetimes
							use:enhance={() =>
								({ result, update }) => {
									update();
									if (result.type !== 'failure') editingId = null;
								}}
							class="space-y-4"
						>
							<input type="hidden" name="id" value={reminder.id} />
							<div class="grid grid-cols-2 gap-4">
								<div class="space-y-1.5 col-span-2 sm:col-span-1">
									<Label for="edit-title-{reminder.id}">
										{t(locale, 'page.reminders.labelTitle')}
									</Label>
									<Input
										id="edit-title-{reminder.id}"
										name="title"
										type="text"
										autocomplete="off"
										value={reminder.title}
										required
									/>
								</div>
								<div class="space-y-1.5">
									<Label for="edit-type-{reminder.id}">
										{t(locale, 'page.reminders.labelType')}
									</Label>
									<Select id="edit-type-{reminder.id}" name="type" bind:value={editType}>
										{#each REMINDER_TYPES as rt (rt.value)}
											<option value={rt.value}>
												{rt.icon}
												{rt.label}
											</option>
										{/each}
									</Select>
								</div>
							</div>
							<ReminderMedicationField
								idPrefix="edit-{reminder.id}"
								options={data.medicationOptions}
								type={editType}
								value={reminder.medicationId}
								companionId={data.companion.id}
							/>
							<div class="space-y-1.5">
								<Label for="edit-dueAt-{reminder.id}">
									{t(locale, 'page.reminders.labelDueDate')}
								</Label>
								<Input
									id="edit-dueAt-{reminder.id}"
									name="dueAt"
									type="datetime-local"
									autocomplete="off"
									value={localDatetimeISO(reminder.dueAt)}
									required
								/>
							</div>
							<div class="space-y-1.5">
								<Label for="edit-description-{reminder.id}">
									{t(locale, 'page.reminders.labelNotes')}
								</Label>
								<MarkdownTextarea
									id="edit-description-{reminder.id}"
									name="description"
									value={reminder.description ?? ''}
									placeholder={t(locale, 'page.reminders.placeholderNotes')}
									rows={3}
								/>
							</div>
							<RecurrenceEditor
								value={reminder}
								userDefault={data.defaultRecurrenceUnit}
								idPrefix="edit-{reminder.id}"
								onRecurrenceChange={(r) => (editRecurrence = r)}
							/>
							<LeadDaysPicker bind:value={editLeads} recurrence={editRecurrence} />
							<div class="flex gap-3">
								<Button type="submit" size="sm">{t(locale, 'common.save')}</Button>
								<Button
									type="button"
									variant="outline"
									size="sm"
									onclick={() => (editingId = null)}
								>
									{t(locale, 'common.cancel')}
								</Button>
							</div>
						</form>
					</CardContent>
				{:else}
					<CardContent class="p-0">
						<div
							class="flex flex-col gap-3 px-6 py-4 transition-colors hover:bg-accent/40 sm:flex-row sm:items-start sm:justify-between sm:gap-4"
						>
							<div class="flex-1 min-w-0">
								<button
									type="button"
									onclick={() => openDetail(reminder)}
									class="flex w-full items-start gap-3 text-left rounded-md min-w-0"
								>
									<span class="text-xl mt-0.5">{TYPE_ICONS[reminder.type] ?? '📌'}</span>
									<div class="min-w-0">
										<div class="flex items-center gap-2 flex-wrap">
											<span class="font-medium text-foreground">{reminder.title}</span>
											{#if overdue}<Badge variant="coral">
													{t(locale, 'page.reminders.overdue')}
												</Badge>{/if}
											{#if reminder.isRecurring}
												<Badge variant="secondary">
													{formatRecurrence(reminder, locale, 'short')}
												</Badge>
											{/if}
										</div>
										{#if reminder.description}
											<div
												class="prose prose-sm dark:prose-invert max-w-none mt-0.5 text-muted-foreground"
											>
												{@html renderMarkdown(reminder.description)}
											</div>
										{/if}
										<p class="text-xs mt-1 {overdue ? 'text-coral' : 'text-muted-foreground'}">
											{t(locale, 'page.reminders.detailDue')}
											<LocalTime date={reminder.dueAt} format="datetime" /><ByLine
												user={reminder.logger}
												variant="inline"
											/>
										</p>
										{#if parseLeadDays(reminder.notifyLeadDays).length}
											<p class="text-xs mt-0.5 text-muted-foreground">
												{formatLeadDays(locale, parseLeadDays(reminder.notifyLeadDays))}
											</p>
										{/if}
									</div>
								</button>
								<!-- Outside the button: a link can't sit inside one. Indented past the type icon. -->
								{#if reminder.medication}
									<div class="mt-1.5 pl-9">
										<MedicationLinkChip
											name={reminder.medication.name}
											href="/{data.companion.id}/medications/{reminder.medication.id}"
										/>
										<DoseDoneNote class="mt-1" supply={doseSupplyOf(reminder.medication)} />
									</div>
								{/if}
							</div>
							{#if data.companion.isActive !== false}
								<div class="flex items-center gap-1 shrink-0 self-end sm:self-auto">
									<Button
										type="button"
										variant="soft"
										size="icon-sm"
										onclick={() => startEdit(reminder)}
										aria-label={t(locale, 'common.edit')}
										title={t(locale, 'common.edit')}
									>
										<Pencil class="h-4 w-4" />
									</Button>
									<ReminderCompleteButtons
										doseOf={reminder.medication?.name}
										onDone={() => {
											const form = dismissFormRegistry.get(reminder.id);
											if (form)
												pendingDismiss.queue(reminder.id, form, reminder.title, {
													allowLogEvent: reminderAllowsLogEvent(reminder)
												});
										}}
										onDoneAndLog={() => submitWithAndEvent(reminder.id)}
										onSkip={() => {
											const form = skipFormRegistry.get(reminder.id);
											if (form)
												pendingDismiss.queue(`skip-${reminder.id}`, form, reminder.title, {
													kind: 'skip'
												});
										}}
										isRecurring={reminder.isRecurring}
										allowLogEvent={reminderAllowsLogEvent(reminder)}
									/>
									<Button
										type="button"
										variant="softDestructive"
										size="icon-sm"
										aria-label={t(locale, 'common.delete')}
										title={t(locale, 'common.delete')}
										onclick={() => {
											deleteReminderId = reminder.id;
											confirmOpen = true;
										}}
									>
										<Trash2 class="h-4 w-4" />
									</Button>
								</div>
							{/if}
						</div>
					</CardContent>
				{/if}
			</Card>
		{/snippet}

		{#if buckets.overdue.length > 0}
			<div>
				<p class="text-xs font-semibold uppercase tracking-wider text-coral mb-2">
					{t(locale, 'page.reminders.groupOverdue')}
				</p>
				<div class="space-y-3" data-active-group>
					{#each buckets.overdue as reminder (reminder.id)}
						{@render reminderCard(reminder)}
					{/each}
				</div>
			</div>
		{/if}

		{#if buckets.today.length > 0}
			<div>
				<p class="text-xs font-semibold uppercase tracking-wider text-gold mb-2">
					{t(locale, 'page.reminders.groupToday')}
				</p>
				<div class="space-y-3" data-active-group>
					{#each buckets.today as reminder (reminder.id)}
						{@render reminderCard(reminder)}
					{/each}
				</div>
			</div>
		{/if}

		{#if buckets.upcoming.length > 0}
			<div>
				<p class="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2">
					{t(locale, 'page.reminders.groupUpcoming')}
				</p>
				<div class="space-y-3" data-active-group>
					{#each buckets.upcoming as reminder (reminder.id)}
						{@render reminderCard(reminder)}
					{/each}
				</div>
			</div>
		{/if}

		<!-- Hidden dismiss forms -->
		{#each active as reminder (reminder.id + '-form')}
			<form
				method="POST"
				action="?/complete"
				use:enhance={clearSubmittingFlag}
				use:registerDismissForm={{ id: reminder.id, registry: dismissFormRegistry }}
				class="hidden"
			>
				<input type="hidden" name="id" value={reminder.id} />
			</form>
		{/each}

		<!-- Hidden skip forms (recurring only) -->
		{#each active.filter((r) => r.isRecurring) as reminder (reminder.id + '-skip-form')}
			<form
				method="POST"
				action="?/skip"
				use:enhance={clearSubmittingFlag}
				use:registerDismissForm={{ id: reminder.id, registry: skipFormRegistry }}
				class="hidden"
			>
				<input type="hidden" name="id" value={reminder.id} />
			</form>
		{/each}
	{/if}

	{#if completed.length > 0}
		<details>
			<summary class="cursor-pointer text-sm select-none hover:opacity-80 text-muted-foreground">
				{tp(locale, 'page.reminders.completedCount', completed.length)}
			</summary>
			<div class="mt-3 flex items-center justify-end gap-2">
				<label for="completed-sort" class="text-xs text-muted-foreground">
					{t(locale, 'page.reminders.sortBy')}
				</label>
				<Select
					id="completed-sort"
					value={completedSort}
					onchange={(e) => (completedSort = e.currentTarget.value as CompletedSort)}
					class="h-8 w-auto py-0 text-xs"
				>
					<option value="created">{t(locale, 'page.reminders.sortCreated')}</option>
					<option value="due">{t(locale, 'page.reminders.sortDue')}</option>
					<option value="completed">{t(locale, 'page.reminders.sortCompleted')}</option>
				</Select>
				<Button
					type="button"
					variant="soft"
					size="icon-sm"
					onclick={() => (completedSortDir = completedSortDir === 'asc' ? 'desc' : 'asc')}
					aria-label={completedSortDir === 'asc'
						? t(locale, 'page.reminders.sortAscending')
						: t(locale, 'page.reminders.sortDescending')}
					title={completedSortDir === 'asc'
						? t(locale, 'page.reminders.sortAscending')
						: t(locale, 'page.reminders.sortDescending')}
				>
					{#if completedSortDir === 'asc'}
						<ArrowUp class="h-4 w-4" />
					{:else}
						<ArrowDown class="h-4 w-4" />
					{/if}
				</Button>
			</div>
			<div class="mt-3 space-y-2">
				{#each completedSorted as reminder (reminder.id)}
					<Card class={editingId !== reminder.id ? 'opacity-60' : ''}>
						{#if editingId === reminder.id}
							<CardContent class="pt-6">
								<form
									method="POST"
									action="?/update"
									use:localDatetimes
									use:enhance={() =>
										({ result, update }) => {
											update();
											if (result.type !== 'failure') editingId = null;
										}}
									class="space-y-4"
								>
									<input type="hidden" name="id" value={reminder.id} />
									<div class="grid grid-cols-2 gap-4">
										<div class="space-y-1.5 col-span-2 sm:col-span-1">
											<Label for="edit-title-{reminder.id}">
												{t(locale, 'page.reminders.labelTitle')}
											</Label>
											<Input
												id="edit-title-{reminder.id}"
												name="title"
												type="text"
												autocomplete="off"
												value={reminder.title}
												required
											/>
										</div>
										<div class="space-y-1.5">
											<Label for="edit-type-{reminder.id}">
												{t(locale, 'page.reminders.labelType')}
											</Label>
											<Select id="edit-type-{reminder.id}" name="type">
												{#each REMINDER_TYPES as rt (rt.value)}
													<option value={rt.value} selected={reminder.type === rt.value}>
														{rt.icon}
														{rt.label}
													</option>
												{/each}
											</Select>
										</div>
									</div>
									<div class="space-y-1.5">
										<Label for="edit-dueAt-{reminder.id}">
											{t(locale, 'page.reminders.labelDueDate')}
										</Label>
										<Input
											id="edit-dueAt-{reminder.id}"
											name="dueAt"
											type="datetime-local"
											autocomplete="off"
											value={localDatetimeISO(reminder.dueAt)}
											required
										/>
									</div>
									<div class="space-y-1.5">
										<Label for="edit-description-{reminder.id}">
											{t(locale, 'page.reminders.labelNotes')}
										</Label>
										<MarkdownTextarea
											id="edit-description-{reminder.id}"
											name="description"
											value={reminder.description ?? ''}
											placeholder={t(locale, 'page.reminders.placeholderNotes')}
											rows={3}
										/>
									</div>
									<RecurrenceEditor
										value={reminder}
										userDefault={data.defaultRecurrenceUnit}
										idPrefix="edit-{reminder.id}"
									/>
									<div class="flex gap-3">
										<Button type="submit" size="sm">{t(locale, 'common.save')}</Button>
										<Button
											type="button"
											variant="outline"
											size="sm"
											onclick={() => (editingId = null)}
										>
											{t(locale, 'common.cancel')}
										</Button>
									</div>
								</form>
							</CardContent>
						{:else}
							<CardContent class="py-3">
								<div class="flex items-center justify-between gap-4">
									<div class="flex min-w-0 flex-wrap items-center gap-2 text-sm">
										<span>{TYPE_ICONS[reminder.type] ?? '📌'}</span>
										<span class="line-through text-muted-foreground">{reminder.title}</span>
										{#if reminder.outcome === 'skipped'}
											<Badge variant="secondary">{t(locale, 'page.reminders.skippedBadge')}</Badge>
										{/if}
										{#if reminder.medication}
											<MedicationLinkChip
												name={reminder.medication.name}
												href="/{data.companion.id}/medications/{reminder.medication.id}"
											/>
										{/if}
										<span class="text-xs text-muted-foreground">
											<LocalTime date={reminder.dueAt} />
										</span>
										{#if reminder.completer}
											<ByLine user={reminder.completer} variant="inline" />
										{/if}
									</div>
									<div class="flex gap-1 shrink-0">
										<Button
											type="button"
											variant="soft"
											size="icon-sm"
											onclick={() => startEdit(reminder)}
											aria-label={t(locale, 'common.edit')}
											title={t(locale, 'common.edit')}
										>
											<Pencil class="h-4 w-4" />
										</Button>
										<form method="POST" action="?/restore" use:enhance>
											<input type="hidden" name="id" value={reminder.id} />
											<Button
												type="submit"
												variant="softSuccess"
												size="icon-sm"
												aria-label={t(locale, 'page.reminders.restore')}
												title={t(locale, 'page.reminders.restore')}
											>
												<RotateCcw class="h-4 w-4" />
											</Button>
										</form>
										<Button
											type="button"
											variant="softDestructive"
											size="icon-sm"
											aria-label={t(locale, 'common.delete')}
											title={t(locale, 'common.delete')}
											onclick={() => {
												deleteReminderId = reminder.id;
												confirmOpen = true;
											}}
										>
											<Trash2 class="h-4 w-4" />
										</Button>
									</div>
								</div>
							</CardContent>
						{/if}
					</Card>
				{/each}
			</div>
		</details>
	{/if}
</div>

<form bind:this={deleteReminderForm} method="POST" action="?/delete" use:enhance class="hidden">
	<input type="hidden" name="id" value={deleteReminderId} />
</form>

<ConfirmDialog
	open={confirmOpen}
	message={t(locale, 'component.confirmDialog.cantBeUndone')}
	onconfirm={() => {
		confirmOpen = false;
		deleteReminderForm?.requestSubmit();
	}}
	oncancel={() => (confirmOpen = false)}
/>
