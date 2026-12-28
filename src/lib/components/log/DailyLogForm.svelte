<script lang="ts">
	import { enhance } from '$app/forms';
	import MarkdownTextarea from '#lib/components/MarkdownTextarea.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Check } from '@lucide/svelte';
	import { localDatetimes } from '#lib/actions/localDatetimes.js';
	import { t, getLocale } from '#lib/i18n/index.js';
	import { eventIcon, eventLabel } from '#lib/i18n/labels.js';
	import type { Species } from '#lib/activityTypes.js';
	import { choiceCustomId, choiceHasDuration, choiceType } from '#lib/activityChoice.js';
	import type { CustomActivityOption } from '#lib/customActivities.js';
	import {
		SPECIES_ACTIVITY_TYPES,
		allowedTypesFor,
		defaultActivityType,
		isActivityAllowed,
		subtypesForAny
	} from '#lib/species.js';
	import ActivityTypePills from '#lib/components/log/ActivityTypePills.svelte';
	import SubtypePills from '#lib/components/log/SubtypePills.svelte';

	interface CompanionOption {
		id: string;
		name: string;
		species: Species;
	}

	// primaryCompanion set → it is the implicit target (route param) and the other
	// companions render as "Also log for" pills. null → "free" mode (dashboard):
	// all companions render as required target checkboxes named companionIds.
	let {
		companions = [],
		primaryCompanion = null,
		customActivities = [],
		initialType = null,
		action = '?/add',
		form
	}: {
		companions?: CompanionOption[];
		primaryCompanion?: CompanionOption | null;
		customActivities?: CustomActivityOption[];
		initialType?: string | null;
		action?: string;
		form: { success?: boolean; error?: string } | null;
	} = $props();

	const locale = getLocale();

	// Primary companion → its species' list. Free mode (dashboard) → the union
	// over every offered companion. Captured once on purpose: callers key this
	// component by companion id, so it remounts on navigation.
	// svelte-ignore state_referenced_locally
	const typeList = primaryCompanion
		? SPECIES_ACTIVITY_TYPES[primaryCompanion.species]
		: allowedTypesFor(companions.map((c) => c.species));

	// Intentionally captures the initial prop value: the type pre-selection comes
	// from the ?type= query param on first render and the pills own it afterwards.
	// A type the species can't take, or a custom activity not on offer, falls
	// back to the species default.
	// svelte-ignore state_referenced_locally
	const initialCustomId = initialType ? choiceCustomId(initialType) : null;
	// svelte-ignore state_referenced_locally
	let selectedType = $state<string | null>(
		initialType &&
			((typeList as readonly string[]).includes(initialType) ||
				(initialCustomId !== null &&
					typeList.includes('other') &&
					customActivities.some((c) => c.id === initialCustomId)))
			? initialType
			: primaryCompanion
				? defaultActivityType(primaryCompanion.species)
				: typeList[0]
	);
	// The stored type of the selected choice ('other' for a custom activity).
	let selectedEventType = $derived(choiceType(selectedType) ?? '');
	let duration = $state('');
	let notes = $state('');
	let subtypes = $state<string[]>([]);

	let siblingCompanions = $derived(
		primaryCompanion
			? companions.filter(
					(c) => c.id !== primaryCompanion!.id && isActivityAllowed(c.species, selectedEventType)
				)
			: []
	);
	// Free mode: only companions that can take the selected type are offered.
	let targetCompanions = $derived(
		primaryCompanion
			? []
			: companions.filter((c) => isActivityAllowed(c.species, selectedEventType))
	);
	let selectedAdditionalIds = $state<string[]>([]);
	let selectedCompanionIds = $state<string[]>([]);
	// Drop selections whose companion is no longer offered for the selected type.
	$effect(() => {
		const ok = (ids: string[], list: CompanionOption[]) =>
			ids.filter((id) => list.some((c) => c.id === id));
		const a = ok(selectedAdditionalIds, siblingCompanions);
		if (a.length !== selectedAdditionalIds.length) selectedAdditionalIds = a;
		const b = ok(selectedCompanionIds, targetCompanions);
		if (b.length !== selectedCompanionIds.length) selectedCompanionIds = b;
	});
	// Free mode: subtypes any checked companion can take (all offered targets
	// while none is checked). Primary mode uses the primary's species list.
	let freeSubtypes = $derived.by(() => {
		if (primaryCompanion) return undefined;
		const checked = targetCompanions.filter((c) => selectedCompanionIds.includes(c.id));
		const pool = checked.length > 0 ? checked : targetCompanions;
		return subtypesForAny(
			pool.map((c) => c.species),
			selectedEventType
		);
	});
	let hasDuration = $derived(choiceHasDuration(selectedType, customActivities));

	function defaultLoggedAt() {
		const now = new Date();
		const offset = now.getTimezoneOffset() * 60000;
		return new Date(now.getTime() - offset).toISOString().slice(0, 16);
	}

	let submitActivity = $derived.by(() => {
		const id = choiceCustomId(selectedType);
		const event = {
			type: selectedEventType,
			customActivity: id ? (customActivities.find((c) => c.id === id) ?? null) : null
		};
		return `${eventIcon(event, primaryCompanion?.species)} ${eventLabel(locale, event)}`;
	});
</script>

{#if form?.success}
	<div
		role="status"
		class="rounded-lg border border-teal/30 bg-teal/10 px-4 py-3 text-sm text-teal animate-fade-in"
	>
		{t(locale, 'page.log.activityLogged')}
	</div>
{/if}

{#if form?.error}
	<div
		role="alert"
		class="rounded-lg border border-coral/30 bg-coral/10 px-4 py-3 text-sm text-coral"
	>
		{form.error}
	</div>
{/if}

<form
	method="POST"
	{action}
	use:localDatetimes
	use:enhance={() =>
		async ({ result, update }) => {
			await update({ reset: false });
			if (result.type === 'success') {
				duration = '';
				notes = '';
				subtypes = [];
				selectedAdditionalIds = [];
				selectedCompanionIds = [];
			}
		}}
	class="space-y-4"
>
	<ActivityTypePills
		types={typeList}
		{customActivities}
		bind:selected={selectedType}
		species={primaryCompanion?.species}
	/>

	<SubtypePills
		type={selectedEventType}
		bind:selected={subtypes}
		species={primaryCompanion?.species}
		values={freeSubtypes}
	/>

	{#if !primaryCompanion}
		<fieldset class="space-y-1.5">
			<legend class="text-sm font-medium text-foreground">
				{t(locale, 'page.log.selectCompanions')}
			</legend>
			<div class="flex flex-wrap gap-2">
				{#each targetCompanions as companion (companion.id)}
					{@const checked = selectedCompanionIds.includes(companion.id)}
					<label class="cursor-pointer">
						<input
							type="checkbox"
							name="companionIds"
							value={companion.id}
							bind:group={selectedCompanionIds}
							class="sr-only peer"
						/>
						<span
							class="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors
							peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2
							{checked
								? 'bg-primary/10 border-primary ring-1 ring-inset ring-primary/40 text-primary'
								: 'border-border text-muted-foreground hover:text-foreground'}"
						>
							{#if checked}
								<Check class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
							{/if}
							{companion.name}
						</span>
					</label>
				{/each}
			</div>
		</fieldset>
	{:else if siblingCompanions.length > 0}
		<fieldset class="space-y-1.5">
			<legend class="text-sm font-medium text-foreground">
				{t(locale, 'page.log.alsoLogFor')}
			</legend>
			<p class="text-xs text-muted-foreground">
				{t(locale, 'page.log.alsoLogForHint')}
			</p>
			<div class="flex flex-wrap gap-2">
				{#each siblingCompanions as sibling (sibling.id)}
					{@const checked = selectedAdditionalIds.includes(sibling.id)}
					<label class="cursor-pointer">
						<input
							type="checkbox"
							name="additionalCompanionIds"
							value={sibling.id}
							bind:group={selectedAdditionalIds}
							class="sr-only peer"
						/>
						<span
							class="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors
							peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2
							{checked
								? 'bg-primary/10 border-primary ring-1 ring-inset ring-primary/40 text-primary'
								: 'border-border text-muted-foreground hover:text-foreground'}"
						>
							{#if checked}
								<Check class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
							{/if}
							{sibling.name}
						</span>
					</label>
				{/each}
			</div>
		</fieldset>
	{/if}

	{#if hasDuration}
		<div class="space-y-1.5 animate-slide-up">
			<Label for="duration">{t(locale, 'page.log.durationLabel')}</Label>
			<div class="flex flex-wrap gap-2">
				{#each [15, 30, 45, 60] as mins (mins)}
					<Button
						type="button"
						variant="outline"
						size="sm"
						onclick={() => (duration = String(mins))}
					>
						{t(locale, 'quickLog.minutes', { minutes: mins })}
					</Button>
				{/each}
				<Input
					id="duration"
					name="durationMinutes"
					type="number"
					min="1"
					max="480"
					autocomplete="off"
					bind:value={duration}
					class="h-9 min-w-20 flex-1"
					placeholder="30"
				/>
			</div>
		</div>
	{/if}

	<div class="space-y-1.5">
		<Label for="loggedAt">{t(locale, 'page.log.whenLabel')}</Label>
		<Input
			id="loggedAt"
			name="loggedAt"
			autocomplete="off"
			type="datetime-local"
			value={defaultLoggedAt()}
			class="h-9"
		/>
	</div>

	<div class="space-y-1.5">
		<Label for="notes">
			{t(locale, 'page.log.notesLabel')}
			<span class="font-normal text-muted-foreground">{t(locale, 'page.log.notesOptional')}</span>
		</Label>
		<MarkdownTextarea
			id="notes"
			name="notes"
			bind:value={notes}
			placeholder={t(locale, 'page.log.notesPlaceholder')}
			rows={3}
		/>
	</div>

	<Button
		type="submit"
		class="w-full text-base"
		size="lg"
		disabled={!primaryCompanion && selectedCompanionIds.length === 0}
	>
		{t(locale, 'page.log.logButton', { activity: submitActivity })}
	</Button>
</form>
