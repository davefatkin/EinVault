<script lang="ts">
	import { tick } from 'svelte';
	import { enhance, type SubmitFunction } from '$app/forms';
	import { refreshAll } from '$app/navigation';
	import LocalTime from '#lib/components/LocalTime.svelte';
	import Modal from '#lib/components/Modal.svelte';
	import PaperlessPicker from '#lib/components/PaperlessPicker.svelte';
	import ReceiptField from '#lib/components/ReceiptField.svelte';
	import ReceiptLink from '#lib/components/supplies/ReceiptLink.svelte';
	import StoreFields from '#lib/components/supplies/StoreFields.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Select } from '#lib/components/ui/select/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import { t, getLocale } from '#lib/i18n/index.js';
	import { moneyInput } from '#lib/money.js';
	import { saveErrorKey } from '#lib/saveError.js';
	import type { PurchaseStore } from '#lib/server/supplies.js';
	import {
		eventAmount,
		formatRunOutAfterCount,
		MAX_PURCHASE_UNITS,
		type SupplyEventView,
		type SupplyKind
	} from '#lib/supplies.js';

	// Log purchase: date, quantity (counted), cost, new expiry, store, product
	// reference, note and an optional receipt, uploaded or picked from
	// Paperless, filed under one of the supply's pets. The page's purchase
	// action saves it all at once. With a `purchase` it edits that one instead:
	// only the details that don't touch the stock, and a receipt if it has none.
	let {
		action,
		purchase = null,
		kind,
		unit,
		currency,
		today,
		companions,
		companionId,
		merchants,
		store,
		paperlessEnabled,
		daysLeft,
		onclose
	}: {
		action: string;
		/** The logged purchase to edit, as the page has it now; null logs a new one. */
		purchase?: SupplyEventView | null;
		kind: SupplyKind;
		unit: string | null;
		currency: string;
		/** Local YYYY-MM-DD from the server: the default and the latest date. */
		today: string;
		/** Active pets the supply is linked to; the receipt goes on one of them. */
		companions: { id: string; name: string }[];
		companionId: string;
		/** Earlier stores, offered as suggestions. */
		merchants: string[];
		/** Where the last purchase came from, to start with; null without one. */
		store: PurchaseStore | null;
		paperlessEnabled: boolean;
		/** Days of stock left, for the add-to-stock hint; null when not a duration supply. */
		daysLeft: number | null;
		onclose: () => void;
	} = $props();
	const locale = getLocale();

	// Read once: a refused save refreshes the page behind the dialog, and that
	// sets a field bound to its data again, over what was typed or chosen.
	// svelte-ignore state_referenced_locally
	const initial = {
		date: today,
		cost:
			purchase?.currency && purchase.costMinor !== null
				? moneyInput(purchase.costMinor, purchase.currency)
				: '',
		merchant: (purchase ?? store)?.merchant ?? '',
		productRef: (purchase ?? store)?.productRef ?? '',
		note: purchase?.note ?? '',
		receiptCompanionId: companionId
	};
	// Live, unlike the fields: the server refuses a cost in another currency.
	const costCurrency = $derived(purchase?.currency ?? currency);
	const amount = $derived(purchase && eventAmount(locale, purchase, kind, unit));
	let saving = $state(false);
	let error = $state<string | null>(null);
	let errorBox = $state<HTMLElement | null>(null);
	let pickerOpen = $state(false);
	let paperlessId = $state<number | null>(null);
	// The last save was answered with a 404: the supply or the purchase is gone.
	let gone = false;

	function pickPaperless(id: number) {
		paperlessId = id;
		pickerOpen = false;
	}

	// Escape reaches the picker first and then the Modal's window listener in
	// the same dispatch. Closing the picker a task later keeps the Modal locked
	// for that listener, so Escape closes only the picker.
	function closePicker() {
		setTimeout(() => (pickerOpen = false));
	}

	function close() {
		onclose();
		// Nothing left to lose now, so the page can show what is gone.
		if (gone) void refreshAll();
	}

	// A save that fails must leave the dialog as it is, chosen file included.
	const submit: SubmitFunction = () => {
		saving = true;
		error = null;
		gone = false;
		return async ({ result, update }) => {
			if (result.type === 'failure') {
				error = String(result.data?.error ?? t(locale, 'error.purchaseFailed'));
				// Brings in what the save was refused for, such as a new currency.
				// update() would also repeat the message on the page behind. After a 404 the
				// supply may be gone, and a refresh would swap the page for the error page,
				// so that one waits until the dialog closes.
				gone = result.status === 404;
				if (!gone) await refreshAll();
			} else if (result.type === 'error') {
				// update() would swap the page for the error page. When a proxy answered,
				// only the error itself has the status.
				error = t(
					locale,
					saveErrorKey(result.status ?? result.error.status, 'error.purchaseSaveUnconfirmed')
				);
			} else {
				// Without navigate: false the page would lose its query, and with it
				// how far the history was opened.
				await update({ reset: false, navigate: false });
				if (result.type === 'success') onclose();
			}
			saving = false;
			if (!error) return;
			// The Save button can be below the fold, the message is at the top.
			await tick();
			errorBox?.scrollIntoView({ block: 'center' });
		};
	};

	const field = 'space-y-1.5';
	const hint = 'text-xs text-muted-foreground';
</script>

<Modal
	title={t(locale, purchase ? 'page.supplies.editPurchase' : 'page.supplies.logPurchase')}
	onclose={close}
	locked={saving || pickerOpen}
>
	<form method="POST" {action} enctype="multipart/form-data" use:enhance={submit} class="space-y-4">
		{#if error}
			<p bind:this={errorBox} role="alert" class="text-sm text-destructive">{error}</p>
		{/if}
		{#if purchase}
			<div class="space-y-1">
				<p class="wrap-anywhere text-sm text-foreground">
					<LocalTime date={purchase.at} format="date" />{amount ? ` · ${amount}` : ''}
				</p>
				<p class={hint}>{t(locale, 'page.supplies.editPurchaseHint')}</p>
			</div>
		{/if}
		<div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
			{#if !purchase}
				<div class={field}>
					<Label for="purchase-date">{t(locale, 'page.supplies.labelPurchaseDate')}</Label>
					<Input
						id="purchase-date"
						name="date"
						type="date"
						required
						max={today}
						value={initial.date}
					/>
				</div>
				{#if kind === 'counted'}
					<div class={field}>
						<Label for="purchase-quantity">
							{t(locale, 'page.supplies.labelQuantity')}{unit ? ` (${unit})` : ''}
						</Label>
						<Input
							id="purchase-quantity"
							name="quantity"
							type="text"
							inputmode="decimal"
							autocomplete="off"
							required
						/>
					</div>
				{:else}
					<div class={field}>
						<Label for="purchase-units">{t(locale, 'page.supplies.labelUnits')}</Label>
						<Input
							id="purchase-units"
							name="units"
							type="number"
							min={1}
							max={MAX_PURCHASE_UNITS}
							step={1}
							value={1}
						/>
					</div>
				{/if}
			{/if}
			<div class={field}>
				<Label for="purchase-cost">
					{t(locale, 'page.supplies.labelCost', { currency: costCurrency })}
				</Label>
				<Input
					id="purchase-cost"
					name="cost"
					type="text"
					inputmode="decimal"
					autocomplete="off"
					value={initial.cost}
				/>
			</div>
			{#if !purchase}
				<div class={field}>
					<Label for="purchase-expiresOn">{t(locale, 'page.supplies.labelNewExpiry')}</Label>
					<Input
						id="purchase-expiresOn"
						name="expiresOn"
						type="date"
						aria-describedby="purchase-expiresOn-hint"
					/>
					<p id="purchase-expiresOn-hint" class={hint}>
						{t(locale, 'page.supplies.newExpiryHint')}
					</p>
				</div>
			{/if}
			<StoreFields
				idPrefix="purchase"
				{merchants}
				merchant={initial.merchant}
				productRef={initial.productRef}
			/>
		</div>

		{#if !purchase && kind === 'duration' && (daysLeft ?? 0) > 0}
			<div class="space-y-1">
				<label class="flex cursor-pointer items-center gap-2">
					<input
						id="purchase-addsToStock"
						type="checkbox"
						name="addsToStock"
						aria-describedby="purchase-addsToStock-hint"
						class="rounded border-input"
					/>
					<span class="text-sm text-foreground">{t(locale, 'page.supplies.addToStock')}</span>
				</label>
				<p id="purchase-addsToStock-hint" class={hint}>
					{t(locale, 'page.supplies.addToStockHint', {
						left: formatRunOutAfterCount(locale, daysLeft ?? 0)
					})}
				</p>
			</div>
		{/if}

		{#if purchase?.receipt}
			<p class="text-sm"><ReceiptLink receipt={purchase.receipt} /></p>
		{:else}
			<ReceiptField
				idPrefix="purchase"
				{paperlessEnabled}
				bind:paperlessId
				onbrowse={() => (pickerOpen = true)}
			/>

			{#if companions.length > 1}
				<div class={field}>
					<Label for="purchase-receiptCompanionId">{t(locale, 'page.supplies.receiptFor')}</Label>
					<Select
						id="purchase-receiptCompanionId"
						name="receiptCompanionId"
						value={initial.receiptCompanionId}
					>
						{#each companions as companion (companion.id)}
							<option value={companion.id}>{companion.name}</option>
						{/each}
					</Select>
				</div>
			{:else}
				<input type="hidden" name="receiptCompanionId" value={companionId} />
			{/if}
		{/if}

		<div class={field}>
			<Label for="purchase-note">{t(locale, 'page.supplies.labelNote')}</Label>
			<Textarea id="purchase-note" name="note" rows={2} value={initial.note} />
		</div>

		<!-- Not at the top: the Modal focuses the first input. -->
		<input type="hidden" name="currency" value={costCurrency} />
		{#if purchase}<input type="hidden" name="eventId" value={purchase.id} />{/if}
		<div class="flex flex-wrap gap-3">
			<Button type="submit" disabled={saving}>
				{saving ? t(locale, 'common.saving') : t(locale, 'page.supplies.savePurchase')}
			</Button>
			<Button type="button" variant="outline" disabled={saving} onclick={close}>
				{t(locale, 'common.cancel')}
			</Button>
		</div>
	</form>
</Modal>

{#if paperlessEnabled}
	<!-- Outside the Modal: its transformed dialog would trap the picker's fixed overlay. -->
	<PaperlessPicker open={pickerOpen} onpick={pickPaperless} onclose={closePicker} />
{/if}
