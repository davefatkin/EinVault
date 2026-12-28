<script lang="ts">
	import { ChevronLeft, Wallet } from '@lucide/svelte';
	import { Card, CardContent } from '#lib/components/ui/card/index.js';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import ExpenseForm from '#lib/components/spending/ExpenseForm.svelte';
	import { t, getLocale } from '#lib/i18n/index.js';
	import type { ExpenseFormValues } from '#lib/spending.js';

	let { data, form } = $props();
	const locale = getLocale();
	// A failed save sends back what was typed and the currency to show.
	const failed = $derived(
		form && 'values' in form ? (form as { values: ExpenseFormValues; currency: string }) : null
	);
	let round = $state(0);
	const base = $derived(`/${data.companion.id}/spending`);
</script>

<svelte:head>
	<title>{t(locale, 'page.spending.newTitle')} | {data.companion.name} | EinVault</title>
</svelte:head>

<div class="mx-auto max-w-3xl space-y-6 pb-20 md:pb-0">
	<a
		href={base}
		class="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
	>
		<ChevronLeft class="h-4 w-4" />
		{t(locale, 'page.spending.backToList')}
	</a>

	<PageHeader title={t(locale, 'page.spending.newTitle')} tint="teal">
		{#snippet icon()}<Wallet class="h-5 w-5" />{/snippet}
	</PageHeader>

	<Card>
		<CardContent class="px-4 pt-6 sm:px-6">
			<!-- The form seeds its fields once; another copy or linked record needs a fresh one. -->
			{#key `${data.companion.id} ${data.copiedId} ${data.document?.id} ${data.healthEvent?.id} ${round}`}
				<ExpenseForm
					action="?/create"
					values={failed?.values ?? data.values}
					error={form?.error}
					currency={failed?.currency ?? data.currency}
					companions={data.companions}
					merchants={data.merchants}
					document={data.document}
					healthEvent={data.healthEvent}
					recordedCosts={data.recordedCosts}
					today={data.today}
					paperlessEnabled={data.paperlessEnabled ?? false}
					cancelHref={base}
					onrestart={() => round++}
				/>
			{/key}
		</CardContent>
	</Card>
</div>
