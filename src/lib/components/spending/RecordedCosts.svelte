<script lang="ts">
	import { t, getLocale } from '#lib/i18n/index.js';
	import { expenseTitle } from '#lib/i18n/labels.js';
	import { formatMoney } from '#lib/money.js';
	import type { RecordedCost } from '#lib/server/recorded-costs.js';

	// Costs already recorded on a document or health event, one line each, in
	// full and in their own currency. Shows nothing without any.
	let { costs, label }: { costs: RecordedCost[]; label: string } = $props();
	const locale = getLocale();
	const id = $props.id();
</script>

{#if costs.length > 0}
	<div>
		<p {id} class="mb-1 text-xs font-medium text-muted-foreground">{label}</p>
		<ul aria-labelledby={id} class="space-y-1 text-sm">
			{#each costs as cost (cost.key)}
				{@const title = expenseTitle(locale, {
					title: cost.title,
					lines: cost.categories.map((category) => ({ category }))
				})}
				<li class="flex flex-wrap items-baseline gap-x-2">
					{#if cost.href}
						<a href={cost.href} class="min-w-0 wrap-anywhere text-primary-link hover:underline">
							{title}
						</a>
					{:else}
						<span class="min-w-0 wrap-anywhere text-foreground">{title}</span>
					{/if}
					<span class="tabular-nums text-foreground">
						{formatMoney(cost.amountMinor, cost.currency, locale)}
					</span>
					{#if cost.source === 'supply'}
						<span class="text-xs text-muted-foreground">
							{t(locale, 'page.spending.fromSupplies')}
						</span>
					{/if}
				</li>
			{/each}
		</ul>
	</div>
{/if}
