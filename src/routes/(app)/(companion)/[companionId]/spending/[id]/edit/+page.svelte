<script lang="ts">
	import { page } from '$app/state';
	import { ChevronLeft, Wallet } from '@lucide/svelte';
	import { Card, CardContent } from '#lib/components/ui/card/index.js';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import ExpenseForm from '#lib/components/spending/ExpenseForm.svelte';
	import { t, getLocale } from '#lib/i18n/index.js';
	import { expenseTitle } from '#lib/i18n/labels.js';
	import { listQuery, type ExpenseFormValues } from '#lib/spending.js';

	let { data, form } = $props();
	const locale = getLocale();
	// A failed save sends back what was typed.
	const failedValues = $derived(
		form && 'values' in form ? (form.values as ExpenseFormValues) : null
	);
	const title = $derived(expenseTitle(locale, data.expense));
	const detailHref = $derived(
		`/${data.companion.id}/spending/${data.expense.id}${listQuery(page.url.searchParams)}`
	);
</script>

<svelte:head>
	<title>{t(locale, 'page.spending.editTitle')} | {title} | EinVault</title>
</svelte:head>

<div class="mx-auto max-w-3xl space-y-6 pb-20 md:pb-0">
	<a
		href={detailHref}
		class="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
	>
		<ChevronLeft class="h-4 w-4 shrink-0" />
		<span class="min-w-0 wrap-anywhere">{title}</span>
	</a>

	<PageHeader title={t(locale, 'page.spending.editTitle')} tint="teal">
		{#snippet icon()}<Wallet class="h-5 w-5" />{/snippet}
	</PageHeader>

	<Card>
		<CardContent class="px-4 pt-6 sm:px-6">
			<!-- The form seeds its fields once; another expense needs a fresh one. -->
			{#key data.expense.id}
				<ExpenseForm
					action="?/update"
					values={failedValues ?? data.values}
					error={form?.error}
					currency={data.expense.currency}
					companions={data.companions}
					merchants={data.merchants}
					document={data.expense.document}
					healthEvent={data.expense.healthEvent}
					today={data.today}
					paperlessEnabled={data.paperlessEnabled ?? false}
					cancelHref={detailHref}
				/>
			{/key}
		</CardContent>
	</Card>
</div>
