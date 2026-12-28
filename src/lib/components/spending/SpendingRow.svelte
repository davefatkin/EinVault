<script lang="ts">
	import { formatDateOnly, formatYmd } from '#lib/date.js';
	import { t, getLocale } from '#lib/i18n/index.js';
	import { expenseCategoryLabel } from '#lib/i18n/labels.js';
	import { formatMoney } from '#lib/money.js';
	import type { SpendingRowView } from '#lib/spending.js';

	// One expense or supply purchase in the entries list.
	let { row, showYear }: { row: SpendingRowView; showYear: boolean } = $props();
	const locale = getLocale();

	const date = $derived(
		(showYear
			? formatDateOnly(row.date, locale)
			: formatYmd(row.date, locale, { month: 'short', day: 'numeric' })) ?? row.date
	);
	const categories = $derived.by(() => {
		const names = row.categories.slice(0, 2).map((c) => expenseCategoryLabel(locale, c));
		const more = row.categories.length - names.length;
		const text = names.join(', ');
		return more > 0
			? `${text} ${t(locale, 'page.spending.moreCategories', { count: more })}`
			: text;
	});
	const amount = $derived.by(() => {
		const share = formatMoney(row.shownMinor, row.currency, locale);
		if (row.shownMinor === row.fullMinor) return share;
		return t(locale, 'page.spending.shareOf', {
			share,
			total: formatMoney(row.fullMinor, row.currency, locale)
		});
	});
	const title = $derived(row.title || categories);
</script>

<div
	class="relative flex items-baseline gap-4 px-4 py-3 text-sm sm:px-5 {row.href
		? 'transition-colors hover:bg-accent/40'
		: ''}"
>
	<div class="min-w-0 flex-1 space-y-0.5">
		{#if row.href}
			<!-- The link covers the whole row, for an easier tap. -->
			<a
				href={row.href}
				class="font-medium text-foreground wrap-anywhere after:absolute after:inset-0 after:content-[''] hover:underline focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
			>
				{title}
			</a>
		{:else}
			<span class="font-medium text-foreground wrap-anywhere">{title}</span>
		{/if}
		<p class="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
			<span class="tabular-nums">{date}</span>
			{#if row.title}<span>{categories}</span>{/if}
			{#if row.merchant}<span class="wrap-anywhere">{row.merchant}</span>{/if}
			{#if row.source === 'supply'}<span>{t(locale, 'page.spending.fromSupplies')}</span>{/if}
		</p>
	</div>
	<p class="max-w-[45%] shrink-0 text-right font-medium tabular-nums text-foreground">{amount}</p>
</div>
