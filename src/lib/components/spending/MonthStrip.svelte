<script lang="ts">
	import { formatYmd } from '#lib/date.js';
	import { getLocale } from '#lib/i18n/index.js';
	import { formatMoney } from '#lib/money.js';
	import { monthScale } from '#lib/spending.js';

	// A year's twelve totals as bars, each linking to its month.
	let {
		months,
		year,
		currentMonth,
		currency,
		monthHref
	}: {
		months: number[];
		year: number;
		currentMonth: string; // YYYY-MM
		currency: string;
		monthHref: (ym: string) => string;
	} = $props();
	const locale = getLocale();

	const scale = $derived(monthScale(months));
	const bars = $derived(
		months.map((amountMinor, i) => {
			const ym = `${year}-${String(i + 1).padStart(2, '0')}`;
			const name = (opts: Intl.DateTimeFormatOptions) => formatYmd(`${ym}-01`, locale, opts) ?? ym;
			return {
				ym,
				height: scale.heights[i],
				narrow: name({ month: 'narrow' }),
				short: name({ month: 'short' }),
				name: name({ month: 'long', year: 'numeric' }),
				amount: formatMoney(amountMinor, currency, locale)
			};
		})
	);
</script>

{#snippet column(bar: (typeof bars)[number])}
	<span class="flex h-28 items-end lg:h-52 justify-center px-0.5" aria-hidden="true">
		{#if bar.height > 0}
			<span
				class="w-full max-w-6 min-h-0.5 rounded-t-[4px] bg-primary transition-[filter] group-hover:brightness-110"
				style:height="{bar.height}%"
			></span>
		{/if}
	</span>
	<span
		class="block border-t border-input pt-1 text-center text-[11px] leading-4"
		aria-hidden="true"
	>
		<span class="@min-[26rem]:hidden">{bar.narrow}</span>
		<span class="hidden @min-[26rem]:inline">{bar.short}</span>
	</span>
{/snippet}

<!-- The small outdent makes each column 24px wide on a 360px phone. -->
<div class="@container -mx-0.5 min-w-0">
	<!-- Names the height of the tallest bar; the bars' own amounts are in their labels. -->
	<p
		class="border-b border-border pb-0.5 text-right text-[11px] tabular-nums text-muted-foreground"
		aria-hidden="true"
	>
		{formatMoney(scale.largest, currency, locale)}
	</p>
	<ol class="grid grid-cols-12">
		{#each bars as bar (bar.ym)}
			<li class="min-w-0">
				<!-- A month still to come has nothing to open. -->
				{#if bar.ym <= currentMonth}
					{@const label = `${bar.name}: ${bar.amount}`}
					<a
						href={monthHref(bar.ym)}
						aria-label={label}
						title={label}
						class="group block rounded-md text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
					>
						{@render column(bar)}
					</a>
				{:else}
					<div class="text-muted-foreground">
						<span class="sr-only">{bar.name}</span>
						{@render column(bar)}
					</div>
				{/if}
			</li>
		{/each}
	</ol>
</div>
