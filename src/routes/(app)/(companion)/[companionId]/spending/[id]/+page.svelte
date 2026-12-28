<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import {
		ChevronLeft,
		HeartPulse,
		Paperclip,
		Pencil,
		Repeat,
		Trash2,
		Wallet
	} from '@lucide/svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Card, CardContent } from '#lib/components/ui/card/index.js';
	import { Alert, AlertDescription } from '#lib/components/ui/alert/index.js';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import RecordedCosts from '#lib/components/spending/RecordedCosts.svelte';
	import ConfirmDialog from '#lib/components/ConfirmDialog.svelte';
	import { formatDateOnly } from '#lib/date.js';
	import { t, getLocale } from '#lib/i18n/index.js';
	import { expenseCategoryLabel, expenseTitle, petNames, shareLabel } from '#lib/i18n/labels.js';
	import { formatMoney } from '#lib/money.js';
	import { listQuery } from '#lib/spending.js';

	let { data, form } = $props();
	const locale = getLocale();

	const expense = $derived(data.expense);
	const base = $derived(`/${data.companion.id}/spending`);
	// The list this was opened from, or the plain one.
	const query = $derived(listQuery(page.url.searchParams));
	const canEdit = $derived(data.companion.isActive !== false);
	const title = $derived(expenseTitle(locale, expense));
	const split = $derived(expense.lines.length > 1);
	const pets = $derived(petNames(locale, expense.companions));

	let confirmDelete = $state(false);
	let deleteForm = $state<HTMLFormElement | null>(null);
</script>

<svelte:head>
	<title>{title} | {data.companion.name} | EinVault</title>
</svelte:head>

<div class="mx-auto max-w-3xl space-y-6 pb-20 md:pb-0">
	<a
		href="{base}{query}"
		class="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
	>
		<ChevronLeft class="h-4 w-4" />
		{t(locale, 'page.spending.backToList')}
	</a>

	{#if !canEdit}
		<div class="rounded-lg bg-muted/50 px-4 py-2.5 text-sm text-muted-foreground">
			{t(locale, 'page.spending.archivedNotice', { name: data.companion.name })}
		</div>
	{/if}

	{#if form?.error}
		<Alert variant="coral"><AlertDescription>{form.error}</AlertDescription></Alert>
	{/if}

	<PageHeader {title} tint="teal">
		{#snippet icon()}<Wallet class="h-5 w-5" />{/snippet}
	</PageHeader>
	<!-- Its own row, so the buttons wrap at phone width. -->
	{#if canEdit}
		<div class="flex flex-wrap gap-2">
			<Button variant="soft" size="sm" href="{base}/{expense.id}/edit{query}">
				<Pencil class="h-4 w-4 mr-1.5" />{t(locale, 'common.edit')}
			</Button>
			<Button variant="soft" size="sm" href="{base}/new?copy={expense.id}">
				<Repeat class="h-4 w-4 mr-1.5" />{t(locale, 'page.spending.logAgain')}
			</Button>
			<Button variant="softDestructive" size="sm" onclick={() => (confirmDelete = true)}>
				<Trash2 class="h-4 w-4 mr-1.5" />{t(locale, 'common.delete')}
			</Button>
		</div>
	{/if}

	<Card>
		<CardContent class="space-y-4 p-5">
			<div class="space-y-1">
				<p
					class="wrap-anywhere text-2xl font-semibold tabular-nums text-foreground"
					data-testid="expense-total"
				>
					{shareLabel(locale, data.shareMinor, data.totalMinor, expense.currency)}
				</p>
				<p class="flex flex-wrap gap-x-4 gap-y-0.5 text-sm text-muted-foreground">
					<span>{formatDateOnly(expense.spentOn, locale) ?? expense.spentOn}</span>
					{#if expense.title && !split}
						<span>{expenseCategoryLabel(locale, expense.lines[0].category)}</span>
					{/if}
					{#if expense.merchant}<span class="wrap-anywhere">{expense.merchant}</span>{/if}
				</p>
				{#if data.severalPets}
					<p class="text-sm text-muted-foreground">
						{t(locale, 'page.spending.labelPets')}: <span class="text-foreground">{pets}</span>
					</p>
				{/if}
			</div>

			{#if split}
				<ul class="divide-y divide-border border-y text-sm">
					{#each expense.lines as line (line.category)}
						<li class="flex items-baseline justify-between gap-4 py-2">
							<span class="text-foreground">{expenseCategoryLabel(locale, line.category)}</span>
							<span class="tabular-nums text-foreground">
								{formatMoney(line.amountMinor, expense.currency, locale)}
							</span>
						</li>
					{/each}
				</ul>
			{/if}

			{#if expense.note}
				<p class="whitespace-pre-line text-sm wrap-anywhere text-foreground">{expense.note}</p>
			{/if}

			{#if expense.document || expense.healthEvent}
				<dl class="space-y-2 text-sm">
					{#if expense.document}
						<div>
							<dt class="text-muted-foreground">{t(locale, 'page.spending.linkedDocument')}</dt>
							<dd>
								<a
									href={expense.document.url}
									target="_blank"
									rel="noopener"
									class="inline-flex items-start gap-1.5 text-primary-link hover:underline"
								>
									<Paperclip class="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
									<span class="min-w-0 wrap-anywhere">{expense.document.title}</span>
								</a>
							</dd>
						</div>
					{/if}
					{#if expense.healthEvent}
						<div>
							<dt class="text-muted-foreground">{t(locale, 'page.spending.linkedEvent')}</dt>
							<dd>
								<a
									href="/{expense.healthEvent.companionId}/health?detailHealth={expense.healthEvent
										.id}"
									class="inline-flex items-start gap-1.5 text-primary-link hover:underline"
								>
									<HeartPulse class="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
									<span class="min-w-0 wrap-anywhere">{expense.healthEvent.title}</span>
								</a>
							</dd>
						</div>
					{/if}
				</dl>
			{/if}
			<RecordedCosts costs={data.otherCosts} label={t(locale, 'page.spending.otherCosts')} />
		</CardContent>
	</Card>
</div>

{#if canEdit}
	<form bind:this={deleteForm} method="POST" action="?/delete" use:enhance class="hidden"></form>
	<ConfirmDialog
		open={confirmDelete}
		message={t(locale, 'page.spending.deleteConfirm')}
		onconfirm={() => {
			confirmDelete = false;
			deleteForm?.requestSubmit();
		}}
		oncancel={() => (confirmDelete = false)}
	/>
{/if}
