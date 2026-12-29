<script lang="ts">
	import { page } from '$app/state';
	import { ChevronLeft, ChevronRight, Plus, Wallet } from '@lucide/svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import SpendingRow from '#lib/components/spending/SpendingRow.svelte';
	import SpendingSummary from '#lib/components/spending/SpendingSummary.svelte';
	import type { ExpenseCategory } from '#lib/activityTypes.js';
	import { formatYmd } from '#lib/date.js';
	import { t, getLocale } from '#lib/i18n/index.js';
	import { expenseCategoryLabel } from '#lib/i18n/labels.js';
	import { listQuery, periodQuery, switchPeriod, type Period } from '#lib/spending.js';

	let { data } = $props();
	const locale = getLocale();

	const canEdit = $derived(data.companion.isActive !== false);
	const newHref = $derived(`/${data.companion.id}/spending/new`);

	// What an expense's page needs to come back to this list.
	const query = $derived(listQuery(page.url.searchParams));

	/** Every link on the page: `show` is left out unless asked for, so other changes reset it. */
	function pageHref(
		period: Period,
		category: ExpenseCategory | null,
		{ show, allPets = data.allPets }: { show?: number; allPets?: boolean } = {}
	): string {
		return [
			`?${periodQuery(period)}`,
			allPets && 'pets=all',
			category && `category=${category}`,
			show && `show=${show}`
		]
			.filter(Boolean)
			.join('&');
	}

	const scopes = $derived([
		{ allPets: false, label: data.companion.name },
		{ allPets: true, label: t(locale, 'page.spending.allPets') }
	]);

	const KINDS = [
		{ kind: 'month', labelKey: 'page.spending.periodMonth' },
		{ kind: 'year', labelKey: 'page.spending.periodYear' },
		{ kind: 'all', labelKey: 'page.spending.periodAll' }
	] as const;

	const periodLabel = $derived.by(() => {
		const { period } = data;
		if (period.kind === 'all') return null;
		return period.kind === 'month'
			? formatYmd(`${period.ym}-01`, locale, { month: 'long', year: 'numeric' })
			: formatYmd(`${period.year}-01-01`, locale, { year: 'numeric' });
	});
</script>

<svelte:head>
	<title>{t(locale, 'page.spending.title')} | {data.companion.name} | EinVault</title>
</svelte:head>

<!-- One choice of a set, shared by the pet switch and the period control. -->
{#snippet segment(
	href: string,
	label: string,
	current: boolean,
	aria: 'page' | 'true',
	fit = 'min-w-0 wrap-anywhere'
)}
	<a
		{href}
		aria-current={current ? aria : undefined}
		data-sveltekit-noscroll
		data-sveltekit-keepfocus
		class="flex min-h-9 items-center rounded-lg px-3 py-1 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card {fit} {current
			? 'bg-primary text-primary-foreground'
			: 'text-muted-foreground hover:bg-accent hover:text-foreground'}"
	>
		{label}
	</a>
{/snippet}

{#snippet step(target: Period | null, label: string, Icon: typeof ChevronLeft)}
	{#if target}
		<a
			href={pageHref(target, data.category)}
			aria-label={label}
			title={label}
			data-sveltekit-noscroll
			data-sveltekit-keepfocus
			class="flex h-10 w-10 items-center justify-center rounded-xl text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
		>
			<Icon class="h-5 w-5" aria-hidden="true" />
		</a>
	{:else}
		<!-- Keeps its place, so the other arrow doesn't move at either end. -->
		<span class="flex h-10 w-10 items-center justify-center text-muted-foreground/40">
			<Icon class="h-5 w-5" aria-hidden="true" />
		</span>
	{/if}
{/snippet}

<div class="space-y-6 pb-20 md:pb-0">
	{#if !canEdit}
		<div class="rounded-lg bg-muted/50 px-4 py-2.5 text-sm text-muted-foreground">
			{t(locale, 'page.spending.archivedNotice', { name: data.companion.name })}
		</div>
	{/if}

	<PageHeader title={t(locale, 'page.spending.title')} tint="teal">
		{#snippet icon()}<Wallet class="h-5 w-5" />{/snippet}
		{#snippet actions()}
			{#if canEdit}
				<Button size="sm" href={newHref}>
					<Plus class="h-4 w-4 mr-1.5" />
					{t(locale, 'page.spending.add')}
				</Button>
			{/if}
		{/snippet}
	</PageHeader>

	{#if data.severalPets}
		<nav
			aria-label={t(locale, 'page.spending.scopeLabel')}
			class="flex w-fit max-w-full rounded-xl border border-border bg-card p-1"
		>
			{#each scopes as { allPets, label } (allPets)}
				{@render segment(
					pageHref(data.period, data.category, { allPets }),
					label,
					data.allPets === allPets,
					'page',
					// A long pet name wraps; "All pets" stays on one line.
					allPets ? 'shrink-0' : undefined
				)}
			{/each}
		</nav>
	{/if}

	{#if !data.hasCosts}
		<EmptyState
			tint="teal"
			title={t(locale, 'page.spending.empty')}
			body={t(locale, 'page.spending.emptyBody', { name: data.companion.name })}
		>
			{#snippet icon()}<Wallet class="h-5 w-5" />{/snippet}
			{#snippet action()}
				{#if canEdit}
					<Button href={newHref}>{t(locale, 'page.spending.add')}</Button>
				{/if}
			{/snippet}
		</EmptyState>
	{:else}
		<div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
			<div class="inline-flex rounded-xl border border-border bg-card p-1">
				{#each KINDS as { kind, labelKey } (kind)}
					{@render segment(
						pageHref(switchPeriod(data.period, kind, data.today), data.category),
						t(locale, labelKey),
						data.period.kind === kind,
						'true'
					)}
				{/each}
			</div>
			{#if periodLabel}
				<div class="flex grow items-center justify-between sm:grow-0">
					{@render step(data.previous, t(locale, 'page.spending.previous'), ChevronLeft)}
					<p
						class="min-w-24 text-center text-sm font-semibold tabular-nums text-foreground"
						aria-live="polite"
					>
						{periodLabel}
					</p>
					{@render step(data.next, t(locale, 'page.spending.next'), ChevronRight)}
				</div>
			{/if}
		</div>

		{#if data.currencies.length === 0}
			<p class="rounded-2xl border bg-card px-5 py-8 text-center text-sm text-muted-foreground">
				{t(locale, 'page.spending.emptyPeriod')}
			</p>
		{:else}
			{#each data.currencies as report (report.currency)}
				<SpendingSummary
					{report}
					year={data.period.kind === 'year' ? data.period.year : null}
					currentMonth={data.today.slice(0, 7)}
					category={data.category}
					monthHref={(ym) => pageHref({ kind: 'month', ym }, data.category)}
					categoryHref={(category) => pageHref(data.period, category)}
				/>
			{/each}

			<section aria-labelledby="spending-entries">
				<div class="mb-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
					<h2
						id="spending-entries"
						class="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
					>
						{t(locale, 'page.spending.entries')}
					</h2>
					{#if data.category}
						<span class="text-sm font-medium text-foreground">
							{expenseCategoryLabel(locale, data.category)}
						</span>
						<a
							href={pageHref(data.period, null)}
							data-sveltekit-noscroll
							class="ml-auto text-sm text-primary-link hover:underline"
						>
							{t(locale, 'page.spending.clearFilter')}
						</a>
					{/if}
				</div>
				{#if data.rows.length === 0}
					<!-- The period has costs, so only the category filter can leave nothing. -->
					<p class="rounded-2xl border bg-card px-5 py-4 text-sm text-muted-foreground">
						{t(locale, 'page.spending.emptyCategory')}
					</p>
				{:else}
					<ul class="divide-y divide-border overflow-hidden rounded-2xl border bg-card">
						{#each data.rows as row (row.key)}
							<li>
								<SpendingRow
									{row}
									showYear={data.period.kind === 'all'}
									showPets={data.allPets}
									listQuery={query}
								/>
							</li>
						{/each}
					</ul>
					{#if data.moreRows}
						<div class="mt-3 flex justify-center">
							<Button
								variant="soft"
								size="sm"
								href={pageHref(data.period, data.category, { show: data.moreRows })}
								data-sveltekit-noscroll
							>
								{t(locale, 'page.spending.showMore')}
							</Button>
						</div>
					{/if}
				{/if}
			</section>
		{/if}
	{/if}
</div>
