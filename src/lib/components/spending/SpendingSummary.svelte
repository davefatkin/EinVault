<script lang="ts">
	import MonthStrip from './MonthStrip.svelte';
	import type { ExpenseCategory } from '#lib/activityTypes.js';
	import { t, getLocale } from '#lib/i18n/index.js';
	import { expenseCategoryLabel } from '#lib/i18n/labels.js';
	import { formatMoney } from '#lib/money.js';
	import { formatPercent, type CurrencyReport } from '#lib/spending.js';

	// One currency's total, months and breakdown. The page repeats it per currency.
	let {
		report,
		year,
		currentMonth,
		category,
		monthHref,
		categoryHref
	}: {
		report: CurrencyReport;
		year: number | null; // null outside the year view
		currentMonth: string; // YYYY-MM
		category: ExpenseCategory | null; // the one the entries are filtered by
		monthHref: (ym: string) => string;
		categoryHref: (category: ExpenseCategory) => string;
	} = $props();
	const locale = getLocale();
	const id = $props.id();

	// Shares can round down to nothing, which leaves a total of 0 and nothing to chart.
	const months = $derived(report.totalMinor > 0 ? report.months : null);
	const heading = 'mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground';
</script>

<!-- The total is part of each region's name, since the page repeats them per currency. -->
<!-- The bar repeats the percentage beside it, so it is hidden from screen readers. -->
{#snippet share(label: string, amountMinor: number, percent: number)}
	<span class="flex flex-wrap items-baseline gap-x-3">
		<span class="min-w-0 wrap-anywhere text-sm font-medium text-foreground">{label}</span>
		<span class="ml-auto flex items-baseline gap-2 text-sm tabular-nums">
			<span class="text-foreground">{formatMoney(amountMinor, report.currency, locale)}</span>
			<span class="min-w-11 text-right text-muted-foreground">
				{formatPercent(percent, locale)}
			</span>
		</span>
	</span>
	<span class="mt-1.5 block h-2 overflow-hidden rounded-r-[4px] bg-muted" aria-hidden="true">
		<span class="block h-full min-w-0.5 rounded-r-[4px] bg-primary" style:width="{percent}%"></span>
	</span>
{/snippet}

<section
	aria-labelledby="{id}-total"
	class="grid gap-x-10 gap-y-6 rounded-2xl border bg-card p-4 text-card-foreground shadow-sm sm:p-6 {months
		? 'lg:grid-cols-2'
		: ''}"
>
	<div class="min-w-0 space-y-5">
		<p
			id="{id}-total"
			data-testid="spending-total"
			class="break-words font-display text-3xl font-bold tabular-nums text-foreground sm:text-4xl"
		>
			{formatMoney(report.totalMinor, report.currency, locale)}
		</p>
		{#if months && year !== null}
			<MonthStrip {months} {year} {currentMonth} currency={report.currency} {monthHref} />
		{/if}
	</div>

	{#if report.categories.length > 0}
		<div class="min-w-0 space-y-5">
			<section aria-labelledby="{id}-categories {id}-total">
				<h2 id="{id}-categories" class={heading}>
					{t(locale, 'page.spending.byCategory')}
				</h2>
				<ul class="-mx-2">
					{#each report.categories as row (row.category)}
						{@const current = row.category === category}
						<li>
							<a
								href={categoryHref(row.category)}
								aria-current={current ? 'true' : undefined}
								data-sveltekit-noscroll
								data-sveltekit-keepfocus
								class="block rounded-lg px-2 py-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring {current
									? 'bg-accent ring-1 ring-inset ring-input'
									: 'hover:bg-accent/60'}"
							>
								{@render share(
									expenseCategoryLabel(locale, row.category),
									row.amountMinor,
									row.percent
								)}
							</a>
						</li>
					{/each}
				</ul>
			</section>
			{#if report.companions.length > 0}
				<section aria-labelledby="{id}-pets {id}-total">
					<h2 id="{id}-pets" class={heading}>
						{t(locale, 'page.spending.byPet')}
					</h2>
					<ul class="-mx-2">
						{#each report.companions as pet (pet.id)}
							<li class="px-2 py-2">
								{@render share(pet.name, pet.amountMinor, pet.percent)}
							</li>
						{/each}
					</ul>
				</section>
			{/if}
		</div>
	{/if}
</section>
