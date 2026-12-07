<script lang="ts">
	import { Check } from '@lucide/svelte';
	import { t, getLocale } from '#lib/i18n/index.js';
	import { activityTypeOptions, eventIcon } from '#lib/i18n/labels.js';
	import { renderMarkdown } from '#lib/markdown.js';
	import { choiceCustomId } from '#lib/activityChoice.js';
	import { DAILY_EVENT_TYPES, type DailyEventType, type Species } from '#lib/activityTypes.js';
	import type { CustomActivityOption, CustomActivityRef } from '#lib/customActivities.js';

	// `current` is an existing choice to keep visible even when it's not on
	// offer (an event or quick log saved before a species change, or one whose
	// custom activity is archived; `currentCustom` then names it).
	let {
		types,
		customActivities = [],
		selected = $bindable(''),
		current = null,
		currentCustom = null,
		species,
		name = 'type',
		legend,
		compact = false
	}: {
		types: readonly DailyEventType[];
		/** Active custom activities, offered after the built-ins. */
		customActivities?: CustomActivityOption[];
		selected?: string | null;
		current?: string | null;
		currentCustom?: CustomActivityRef | null;
		species?: Species;
		name?: string;
		legend?: string;
		// Small wrapping pills instead of the tile grid, for forms nested in cards.
		compact?: boolean;
	} = $props();

	const locale = getLocale();

	type Option = { value: string; icon: string; label: string };

	let options = $derived.by((): Option[] => {
		const builtIns: readonly DailyEventType[] =
			current &&
			(DAILY_EVENT_TYPES as readonly string[]).includes(current) &&
			!(types as readonly string[]).includes(current)
				? [...types, current as DailyEventType]
				: types;
		// Custom activities are stored as 'other', so they go where 'other' does.
		const customs: Option[] = types.includes('other')
			? customActivities.map((c) => ({
					value: `custom:${c.id}`,
					icon: eventIcon({ type: 'other', customActivity: c }, species),
					label: c.name
				}))
			: [];
		const currentId = current ? choiceCustomId(current) : null;
		if (currentId && currentCustom && !customs.some((c) => c.value === current)) {
			customs.push({
				value: `custom:${currentId}`,
				icon: eventIcon({ type: 'other', customActivity: currentCustom }, species),
				label: currentCustom.name
			});
		}
		return [...activityTypeOptions(locale, builtIns, species), ...customs];
	});

	let selectedCustom = $derived.by(() => {
		// A form reset clears the bound radio group to null.
		const id = choiceCustomId(selected);
		return id ? (customActivities.find((c) => c.id === id) ?? null) : null;
	});
</script>

<fieldset class={compact ? 'space-y-1.5' : 'space-y-2'}>
	<legend class="text-sm font-medium text-foreground">
		{legend ?? t(locale, 'page.log.activityLabel')}
	</legend>
	<div class={compact ? 'flex flex-wrap gap-2' : 'grid grid-cols-2 sm:grid-cols-3 gap-2'}>
		{#each options as opt (opt.value)}
			<label class="cursor-pointer">
				<input type="radio" {name} value={opt.value} bind:group={selected} class="sr-only peer" />
				<span
					class="flex items-center justify-center gap-1 border
				text-sm font-medium transition-all text-center
				{compact ? 'rounded-lg px-3 py-1.5' : 'rounded-xl px-3 py-3'}
				peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2
				{selected === opt.value
						? 'bg-primary/10 border-primary ring-2 ring-inset ring-primary/40 text-primary shadow-sm'
						: 'border-border text-muted-foreground hover:border-border hover:bg-accent hover:text-accent-foreground'}"
				>
					{#if selected === opt.value}
						<Check class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
					{/if}
					{opt.icon}
					{opt.label}
				</span>
			</label>
		{/each}
	</div>
	{#if selectedCustom?.instructions}
		<!-- Keyed so a newly picked activity starts with its instructions closed. -->
		{#key selectedCustom.id}
			<details class="rounded-lg border border-border px-3 py-2 text-sm">
				<summary class="cursor-pointer font-medium text-foreground">
					{t(locale, 'activity.howTo')}
				</summary>
				<div class="prose prose-sm dark:prose-invert max-w-none pt-2">
					{@html renderMarkdown(selectedCustom.instructions)}
				</div>
			</details>
		{/key}
	{/if}
</fieldset>
