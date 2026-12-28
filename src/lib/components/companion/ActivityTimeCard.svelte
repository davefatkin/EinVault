<script lang="ts">
	import { untrack, type Snippet } from 'svelte';
	import { enhance } from '$app/forms';
	import { Timer } from '@lucide/svelte';
	import { Card, CardHeader, CardTitle, CardContent } from '#lib/components/ui/card/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import ActivityTotalsLine from '#lib/components/ActivityTotalsLine.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import { t, getLocale } from '#lib/i18n/index.js';
	import { eventIcon, eventLabel } from '#lib/i18n/labels.js';
	import { formatMinutes } from '#lib/customActivities.js';
	import type { Species } from '#lib/activityTypes.js';
	import {
		ACTIVITY_TIME_ALL,
		ACTIVITY_TIME_RANGES,
		formatWeekLabel,
		parseActivityTimeRange,
		seriesPalette,
		weekSegments,
		type WeekSegment,
		type ActivityTimeData,
		type ActivityTimeRange,
		type ActivityTimeSeries
	} from '#lib/activityTime.js';

	interface Props {
		companionId: string;
		archived: boolean;
		data: ActivityTimeData;
		initialWeeks: ActivityTimeRange;
		initialHidden: string[];
		species?: Species;
	}

	let {
		companionId,
		archived,
		data,
		initialWeeks,
		initialHidden,
		species = 'dog'
	}: Props = $props();
	const locale = getLocale();

	// Seeded once from the server; the controls own them afterwards.
	let weeks = $state<ActivityTimeRange>(untrack(() => initialWeeks));
	let hidden = $state<string[]>(untrack(() => initialHidden));
	let hiddenSet = $derived(new Set(hidden));

	// Slots come from every loaded series, so hiding one or switching the
	// range never repaints the others.
	let palette = $derived(seriesPalette(data.series));

	// Newest week first.
	// All time has no weekly bars; slice(-0) would return every week.
	let shownWeeks = $derived(weeks === ACTIVITY_TIME_ALL ? [] : data.weeks.slice(-weeks).reverse());
	// Shown rows first, hidden ones after, each in the server's order.
	let totalRows = $derived([
		...data.totals.filter((s) => !hiddenSet.has(s.key)),
		...data.totals.filter((s) => hiddenSet.has(s.key))
	]);
	let rangeTotals = $derived.by(() => {
		const totals: Record<string, number> = {};
		for (const w of shownWeeks) {
			for (const [key, m] of Object.entries(w.minutes)) totals[key] = (totals[key] ?? 0) + m;
		}
		return totals;
	});
	// The legend lists every series with time in the range, in stack order.
	let legend = $derived(palette.ordered.filter((s) => (rangeTotals[s.key] ?? 0) > 0));
	let visible = $derived(legend.filter((s) => !hiddenSet.has(s.key)));
	let rows = $derived(
		shownWeeks.map((w) => {
			const segments = weekSegments(w.minutes, visible, palette);
			return {
				start: w.start,
				segments,
				total: segments.reduce((sum, seg) => sum + seg.minutes, 0)
			};
		})
	);
	let maxTotal = $derived(Math.max(1, ...rows.map((r) => r.total)));

	const RANGE_KEY = {
		4: 'page.dashboard.activityTime.range4',
		12: 'page.dashboard.activityTime.range12',
		0: 'page.dashboard.activityTime.rangeAll'
	} as const;

	const label = (s: ActivityTimeSeries) => eventLabel(locale, s);
	const icon = (s: ActivityTimeSeries) => eventIcon(s, species);

	/** The hidden list after toggling `key`; new keys go first so a full list keeps them. */
	function toggled(key: string): string[] {
		return hiddenSet.has(key) ? hidden.filter((k) => k !== key) : [key, ...hidden];
	}

	/** Hover text: the series name, or the merged tail with each part. */
	function segmentTitle(seg: WeekSegment): string {
		const one = (p: WeekSegment['parts'][number]) =>
			`${label(p.series)}: ${formatMinutes(locale, p.minutes)}`;
		if (seg.parts.length === 1) return one(seg.parts[0]);
		const head = `${t(locale, 'page.dashboard.activityTime.otherSegment')}: ${formatMinutes(locale, seg.minutes)}`;
		return [head, ...seg.parts.map(one)].join('\n');
	}

	function rowLabel(row: (typeof rows)[number]): string {
		const head = t(locale, 'page.dashboard.activityTime.weekLabel', {
			date: formatWeekLabel(row.start, locale),
			total: formatMinutes(locale, row.total)
		});
		if (row.segments.length === 0) return head;
		const parts = row.segments.flatMap((seg) =>
			seg.parts.map((p) => `${label(p.series)} ${formatMinutes(locale, p.minutes)}`)
		);
		return `${head} (${parts.join(', ')})`;
	}
</script>

<Card data-testid="activity-time">
	<CardHeader class="pb-3">
		<div class="flex items-center justify-between gap-2">
			<CardTitle class="flex items-center gap-2 text-sm font-semibold">
				<Timer class="h-4 w-4" />
				{t(locale, 'page.dashboard.activityTime.title')}
			</CardTitle>
			<form
				method="POST"
				action="?/setActivityTimeWeeks"
				role="group"
				aria-label={t(locale, 'page.dashboard.activityTime.rangeGroup')}
				class="inline-flex rounded-lg border border-border p-1"
				use:enhance={({ submitter }) => {
					const next = parseActivityTimeRange(
						(submitter as HTMLButtonElement | null)?.value ?? null
					);
					if (next !== null) weeks = next;
					// A failed save stays silent; the next load shows the stored value.
					return async ({ update }) => update({ refreshAll: false, reset: false });
				}}
			>
				{#each ACTIVITY_TIME_RANGES as r (r)}
					<button
						type="submit"
						name="weeks"
						value={r}
						aria-pressed={weeks === r}
						title={r === ACTIVITY_TIME_ALL
							? t(locale, 'page.dashboard.activityTime.rangeAllAria')
							: t(locale, 'page.dashboard.activityTime.rangeAria', { weeks: String(r) })}
						class="min-h-6 rounded-sm px-2 py-1 text-xs font-medium transition-colors {weeks === r
							? 'bg-primary text-primary-foreground'
							: 'text-muted-foreground hover:bg-accent'}"
					>
						{t(locale, RANGE_KEY[r])}
					</button>
				{/each}
			</form>
		</div>
	</CardHeader>
	{#snippet emptyAction()}
		<Button href="/{companionId}/log" variant="outline" size="sm">
			{t(locale, 'page.companion.logActivity')}
		</Button>
	{/snippet}
	{#snippet toggleForm(key: string, off: boolean, cls: string, body: Snippet)}
		<form
			method="POST"
			action="?/setActivityTimeHidden"
			use:enhance={({ formData }) => {
				hidden = formData.getAll('hidden').map(String);
				return async ({ update }) => update({ refreshAll: false, reset: false });
			}}
		>
			{#each toggled(key) as k (k)}
				<input type="hidden" name="hidden" value={k} />
			{/each}
			<button
				type="submit"
				aria-pressed={!off}
				class="{cls} {off ? 'text-muted-foreground opacity-60' : 'text-foreground'}"
			>
				{@render body()}
			</button>
		</form>
	{/snippet}
	<CardContent class="pt-0">
		{#if weeks === ACTIVITY_TIME_ALL}
			{#if data.totals.length === 0}
				<EmptyState
					size="sm"
					title={t(locale, 'page.dashboard.activityTime.emptyAll')}
					action={archived ? undefined : emptyAction}
				/>
			{:else}
				<ul
					class="flex flex-col gap-1.5"
					aria-label={t(locale, 'page.dashboard.activityTime.totals')}
				>
					{#each totalRows as s (s.key)}
						{@const off = hiddenSet.has(s.key)}
						<li>
							{#snippet totalBody()}
								<span class="shrink-0" aria-hidden="true">{icon(s)}</span>
								<span class="min-w-0 flex-1">
									<span class="block truncate font-medium {off ? 'line-through' : ''}">
										{label(s)}
									</span>
									<span class="block text-xs text-muted-foreground">
										<ActivityTotalsLine
											sessions={s.sessions}
											minutes={s.minutes}
											lastAt={s.lastAt}
										/>
									</span>
								</span>
							{/snippet}
							{@render toggleForm(
								s.key,
								off,
								'flex w-full min-h-7 items-center gap-2 rounded-md border border-border px-2 py-1.5 text-left text-sm transition-colors hover:bg-accent',
								totalBody
							)}
						</li>
					{/each}
				</ul>
			{/if}
		{:else if legend.length === 0}
			<EmptyState
				size="sm"
				title={t(locale, 'page.dashboard.activityTime.emptyRange', { weeks: String(weeks) })}
				action={archived ? undefined : emptyAction}
			/>
		{:else}
			<div class="activity-time flex flex-col gap-3">
				<ul
					class="flex flex-wrap gap-1.5"
					aria-label={t(locale, 'page.dashboard.activityTime.legend')}
				>
					{#each legend as s (s.key)}
						{@const off = hiddenSet.has(s.key)}
						<li class="max-w-full">
							{#snippet legendBody()}
								<span
									class="h-2.5 w-2.5 shrink-0 rounded-[3px] {off
										? 'border border-muted-foreground'
										: ''}"
									style:background-color={off ? 'transparent' : palette.colors[s.key]}
									aria-hidden="true"
								></span>
								<span aria-hidden="true">{icon(s)}</span>
								<span class="min-w-0 truncate {off ? 'line-through' : ''}">{label(s)}</span>
								<span class="shrink-0 tabular-nums text-muted-foreground">
									{formatMinutes(locale, rangeTotals[s.key])}
								</span>
							{/snippet}
							{@render toggleForm(
								s.key,
								off,
								'flex max-w-full min-h-7 items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs transition-colors hover:bg-accent',
								legendBody
							)}
						</li>
					{/each}
				</ul>

				{#if visible.length === 0}
					<p class="py-4 text-center text-sm text-muted-foreground">
						{t(locale, 'page.dashboard.activityTime.nothingSelected')}
					</p>
				{:else}
					<!-- The total column is as wide as its longest value, which varies by language. -->
					<ul class="grid grid-cols-[3.75rem_minmax(0,1fr)_auto] gap-x-2 gap-y-1.5">
						{#each rows as row (row.start)}
							<li class="col-span-full grid grid-cols-subgrid items-center">
								<span
									class="truncate text-xs tabular-nums text-muted-foreground"
									aria-hidden="true"
								>
									{formatWeekLabel(row.start, locale)}
								</span>
								<div class="h-3" role="img" aria-label={rowLabel(row)}>
									{#if row.total > 0}
										<!-- Clipped so gaps never push a short bar past its width. -->
										<div
											class="flex h-full gap-[2px] overflow-hidden rounded-r-[4px]"
											style:width="{(row.total / maxTotal) * 100}%"
										>
											{#each row.segments as seg (seg.key)}
												<div
													class="h-full min-w-0 transition-[filter] hover:brightness-110"
													style:flex="{seg.minutes} 1 0%"
													style:background-color={seg.color}
													title={segmentTitle(seg)}
												></div>
											{/each}
										</div>
									{/if}
								</div>
								<span
									class="min-w-14 text-right text-xs font-medium whitespace-nowrap tabular-nums"
									aria-hidden="true"
								>
									{row.total > 0 ? formatMinutes(locale, row.total) : ''}
								</span>
							</li>
						{/each}
					</ul>
				{/if}
			</div>
		{/if}
	</CardContent>
</Card>

<style>
	/* Categorical slots validated (dataviz validate_palette.js) against the
	   card surface in each theme: #ffffff light, #1a1b2e dark. The neutral
	   marks the merged segment of series past slot 8. */
	.activity-time {
		--at-1: #257de0;
		--at-2: #f47230;
		--at-3: #00b894;
		--at-4: #f2a600;
		--at-5: #ee7fac;
		--at-6: #008a17;
		--at-7: #6a4ce2;
		--at-8: #ec4647;
		--at-neutral: #9b97ab;
	}

	@media not print {
		:global(.dark) .activity-time {
			--at-1: #338ced;
			--at-2: #e76624;
			--at-3: #00a888;
			--at-4: #d28e05;
			--at-5: #e24d8b;
			--at-6: #0aac23;
			--at-7: #9887ef;
			--at-8: #eb6263;
			--at-neutral: #7d7a91;
		}
	}
</style>
