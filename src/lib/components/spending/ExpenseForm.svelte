<script lang="ts">
	import { tick } from 'svelte';
	import { enhance, type SubmitFunction } from '$app/forms';
	import { afterNavigate } from '$app/navigation';
	import { FileText, HeartPulse } from '@lucide/svelte';
	import { Alert, AlertDescription } from '#lib/components/ui/alert/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import CompanionChecks from '#lib/components/CompanionChecks.svelte';
	import PaperlessPicker from '#lib/components/PaperlessPicker.svelte';
	import ReceiptField from '#lib/components/ReceiptField.svelte';
	import ExpenseLines from './ExpenseLines.svelte';
	import RecordedCosts from './RecordedCosts.svelte';
	import { t, getLocale, type MessageKey } from '#lib/i18n/index.js';
	import type { CompanionOption } from '#lib/server/companion-options.js';
	import type { RecordedCost } from '#lib/server/recorded-costs.js';
	import {
		MAX_EXPENSE_TITLE_LEN,
		MAX_MERCHANT_LEN,
		type ExpenseFormValues
	} from '#lib/spending.js';

	// Add and edit form for an expense. An amount and a category are enough;
	// the rest is optional or filled in.
	let {
		action,
		values,
		error = null,
		currency,
		companions,
		merchants,
		document = null,
		healthEvent = null,
		recordedCosts = [],
		today,
		paperlessEnabled,
		cancelHref,
		onrestart
	}: {
		action: string;
		/** Starting values, or what a failed save sent back. */
		values: ExpenseFormValues;
		/** Why the page came back, when it was posted without JavaScript. */
		error?: string | null;
		/** What the amounts are typed in. */
		currency: string;
		companions: CompanionOption[];
		/** Earlier stores, offered as suggestions. */
		merchants: string[];
		/** The records behind the linked ids in `values`, for their titles. */
		document?: { id: string; title: string } | null;
		healthEvent?: { id: string; title: string } | null;
		/** What the record this was opened from already cost, so it isn't entered twice. */
		recordedCosts?: RecordedCost[];
		/** Local YYYY-MM-DD, from the server so SSR and hydration agree. */
		today: string;
		paperlessEnabled: boolean;
		cancelHref: string;
		/** Asked for a new expense, from a link to this same page, after a failed save. */
		onrestart?: () => void;
	} = $props();
	const locale = getLocale();

	// The form seeds its fields once; parents key it to start over.
	// svelte-ignore state_referenced_locally
	const initial = values;
	let lines = $state(initial.lines.map((line, id) => ({ id, ...line })));
	let documentId = $state(initial.documentId);
	let healthEventId = $state(initial.healthEventId);
	let paperlessId = $state<number | null>(null);
	let pickerOpen = $state(false);
	let submitting = $state(false);
	// svelte-ignore state_referenced_locally
	let message = $state(error);
	let errorBox = $state<HTMLElement | null>(null);
	let formEl = $state<HTMLFormElement | null>(null);

	/** A status that says nothing was saved gets its own message; after any other it may have been. */
	function saveErrorKey(status: number): MessageKey {
		if (status === 401 || status === 403) return 'error.expenseSaveSignedOut';
		if (status === 413) return 'error.expenseFileTooLarge';
		return 'error.expenseSaveUnconfirmed';
	}

	// Following a link to the page already open keeps this form, old message and all.
	afterNavigate(({ type }) => {
		if (type === 'link' && message) onrestart?.();
	});

	/** Removes a link and moves focus on from its button, which goes with it. */
	async function removeLink(clear: () => void, next: string) {
		clear();
		await tick();
		formEl?.querySelector<HTMLElement>(next)?.focus();
	}

	// A save that fails must leave the form as it is, chosen file included.
	const submit: SubmitFunction = () => {
		submitting = true;
		message = null;
		return async ({ result, update }) => {
			if (result.type === 'error') {
				// update() would swap the page for the error page. When a proxy answered,
				// only the error itself has the status.
				message = t(locale, saveErrorKey(result.status ?? result.error.status));
			} else {
				// By default a failure navigates to the action's URL, which has no query,
				// and the page would load again without what it was opened with.
				await update({ reset: false, navigate: false });
				if (result.type === 'failure')
					message = result.data?.error ?? t(locale, 'error.expenseSaveFailed');
			}
			submitting = false;
			if (!message) return;
			// The Save button is below the fold on a phone, the message at the top.
			await tick();
			errorBox?.scrollIntoView({ block: 'center' });
		};
	};

	const field = 'space-y-1.5';
</script>

<!-- Shown without a title when the record is gone, so the link can still be removed. -->
{#snippet link(
	name: 'documentId' | 'healthEventId',
	label: string,
	id: string,
	title: string | undefined,
	Icon: typeof FileText,
	onremove: () => void
)}
	<div class={field}>
		<p id="expense-{name}" class="text-sm font-medium leading-none text-muted-foreground">
			{label}
		</p>
		<input type="hidden" {name} value={id} />
		<div
			class="flex flex-col items-start gap-x-3 rounded-lg border px-3 py-2 text-sm sm:flex-row sm:items-center sm:justify-between"
		>
			<span class="flex min-w-0 items-center gap-2">
				<Icon class="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
				<span class="min-w-0 wrap-anywhere">{title ?? ''}</span>
			</span>
			<Button
				type="button"
				variant="ghost"
				size="sm"
				class="ml-4 h-8 shrink-0 px-2 sm:ml-0"
				aria-describedby="expense-{name}"
				onclick={onremove}
			>
				{t(locale, 'page.spending.removeLink')}
			</Button>
		</div>
	</div>
{/snippet}

<form
	bind:this={formEl}
	method="POST"
	{action}
	enctype="multipart/form-data"
	use:enhance={submit}
	class="space-y-5"
>
	{#if message}
		<div bind:this={errorBox}>
			<Alert variant="coral"><AlertDescription>{message}</AlertDescription></Alert>
		</div>
	{/if}
	<input type="hidden" name="currency" value={currency} />

	{#if recordedCosts.length > 0}
		<div class="rounded-lg bg-muted/50 px-4 py-2.5" data-testid="already-recorded">
			<RecordedCosts costs={recordedCosts} label={t(locale, 'page.spending.alreadyRecorded')} />
		</div>
	{/if}

	<ExpenseLines bind:lines {currency} />

	<div class="{field} sm:max-w-xs">
		<Label for="expense-date">{t(locale, 'page.spending.labelDate')}</Label>
		<Input id="expense-date" name="date" type="date" required max={today} value={initial.date} />
	</div>

	<div class={field}>
		<Label for="expense-title">{t(locale, 'page.spending.labelTitle')}</Label>
		<Input
			id="expense-title"
			name="title"
			type="text"
			autocomplete="off"
			maxlength={MAX_EXPENSE_TITLE_LEN}
			value={initial.title}
		/>
	</div>

	<div class={field}>
		<Label for="expense-merchant">{t(locale, 'page.spending.labelMerchant')}</Label>
		<Input
			id="expense-merchant"
			name="merchant"
			type="text"
			autocomplete="off"
			list="expense-merchants"
			maxlength={MAX_MERCHANT_LEN}
			value={initial.merchant}
		/>
		<datalist id="expense-merchants">
			{#each merchants as merchant (merchant)}<option value={merchant}></option>{/each}
		</datalist>
	</div>

	{#if companions.length > 1}
		<CompanionChecks
			{companions}
			checkedIds={initial.companionIds}
			legend={t(locale, 'page.spending.labelPets')}
		/>
	{:else}
		{#each companions as companion (companion.id)}
			<input type="hidden" name="companionIds" value={companion.id} />
		{/each}
	{/if}

	{#if documentId}
		{@render link(
			'documentId',
			t(locale, 'page.spending.linkedDocument'),
			documentId,
			document?.id === documentId ? document.title : undefined,
			FileText,
			() => removeLink(() => (documentId = ''), '#expense-receipt')
		)}
	{:else}
		<ReceiptField
			idPrefix="expense"
			{paperlessEnabled}
			bind:paperlessId
			onbrowse={() => (pickerOpen = true)}
		/>
	{/if}

	{#if healthEventId}
		{@render link(
			'healthEventId',
			t(locale, 'page.spending.linkedEvent'),
			healthEventId,
			healthEvent?.id === healthEventId ? healthEvent.title : undefined,
			HeartPulse,
			() => removeLink(() => (healthEventId = ''), '#expense-note')
		)}
	{/if}

	<div class={field}>
		<Label for="expense-note">{t(locale, 'page.spending.labelNote')}</Label>
		<Textarea id="expense-note" name="note" rows={2} value={initial.note} />
	</div>

	<div class="flex flex-wrap gap-3">
		<Button type="submit" disabled={submitting}>
			{submitting ? t(locale, 'common.saving') : t(locale, 'page.spending.save')}
		</Button>
		<Button variant="outline" href={cancelHref}>{t(locale, 'common.cancel')}</Button>
	</div>
</form>

{#if paperlessEnabled}
	<PaperlessPicker
		open={pickerOpen}
		onpick={(id) => {
			paperlessId = id;
			pickerOpen = false;
		}}
		onclose={() => (pickerOpen = false)}
	/>
{/if}
