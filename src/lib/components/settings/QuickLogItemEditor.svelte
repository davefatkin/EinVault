<script lang="ts">
	import { Pill, Trash2 } from '@lucide/svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Select } from '#lib/components/ui/select/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import ActivityTypePills from '#lib/components/log/ActivityTypePills.svelte';
	import SubtypePills from '#lib/components/log/SubtypePills.svelte';
	import { t, getLocale } from '#lib/i18n/index.js';
	import type { DailyEventType } from '#lib/activityTypes.js';
	import { choiceCustomId, choiceHasDuration, choiceType } from '#lib/activityChoice.js';
	import type { CustomActivityOption, CustomActivityRef } from '#lib/customActivities.js';

	export type EditItem =
		| {
				key: number;
				kind: 'activity';
				/** A built-in type or `custom:<id>`. */
				choice: string;
				/** The saved choice, kept on offer even if the species no longer allow it. */
				original: string | null;
				/** The saved custom activity, for when it is archived and off the list. */
				originalCustom: CustomActivityRef | null;
				subtypes: string[];
				duration: string;
				note: string;
		  }
		| { key: number; kind: 'dose'; medicationId: string };

	export interface MedicationOption {
		id: string;
		name: string;
		companionId: string;
	}

	// One row of the quick log editor. `index` is the item's position in the
	// submitted form (the field names are `items[index].*`).
	let {
		item = $bindable(),
		index,
		types,
		customActivities,
		medications,
		companionName,
		removable,
		onremove
	}: {
		item: EditItem;
		index: number;
		types: readonly DailyEventType[];
		customActivities: CustomActivityOption[];
		medications: MedicationOption[];
		companionName: (companionId: string) => string | undefined;
		removable: boolean;
		onremove: () => void;
	} = $props();

	const locale = getLocale();
	const field = (name: string) => `items[${index}].${name}`;
	const hasDuration = $derived.by(() => {
		if (item.kind !== 'activity') return false;
		// An archived activity is off the list; its saved setting still applies.
		const originalId = item.original ? choiceCustomId(item.original) : null;
		const archived =
			originalId && item.originalCustom && !customActivities.some((c) => c.id === originalId)
				? [{ id: originalId, hasDuration: item.originalCustom.hasDuration }]
				: [];
		return choiceHasDuration(item.choice, [...customActivities, ...archived]);
	});
</script>

<div class="space-y-3 rounded-xl border bg-muted/30 p-3">
	<input type="hidden" name={field('kind')} value={item.kind} />

	{#if item.kind === 'activity'}
		<ActivityTypePills
			{types}
			{customActivities}
			current={item.original}
			currentCustom={item.originalCustom}
			bind:selected={item.choice}
			name={field('type')}
			legend={t(locale, 'quickLogs.typeLabel')}
			compact
		/>

		<SubtypePills
			type={choiceType(item.choice) ?? ''}
			bind:selected={item.subtypes}
			name={field('subtypes')}
		/>

		{#if hasDuration}
			<div class="space-y-1.5 animate-slide-up">
				<Label for="ql-duration-{item.key}">{t(locale, 'page.log.durationLabel')}</Label>
				<Input
					id="ql-duration-{item.key}"
					name={field('durationMinutes')}
					type="number"
					min="1"
					max="480"
					autocomplete="off"
					bind:value={item.duration}
					class="h-9 w-32"
					placeholder="30"
				/>
			</div>
		{/if}

		<div class="space-y-1.5">
			<Label for="ql-note-{item.key}">
				{t(locale, 'quickLogs.noteLabel')}
				<span class="font-normal text-muted-foreground">{t(locale, 'page.log.notesOptional')}</span>
			</Label>
			<Textarea
				id="ql-note-{item.key}"
				name={field('note')}
				value={item.note}
				oninput={(e: Event) => {
					if (item.kind === 'activity') item.note = (e.currentTarget as HTMLTextAreaElement).value;
				}}
				rows={2}
				placeholder={t(locale, 'quickLogs.notePlaceholder')}
			/>
		</div>
	{:else}
		<div class="space-y-1.5">
			<Label for="ql-med-{item.key}" class="flex items-center gap-1.5">
				<Pill class="h-4 w-4 text-teal" aria-hidden="true" />
				{t(locale, 'quickLog.medicationLabel')}
			</Label>
			<Select
				id="ql-med-{item.key}"
				name={field('medicationId')}
				bind:value={item.medicationId}
				required
			>
				<option value="" disabled>{t(locale, 'quickLog.medicationPlaceholder')}</option>
				{#each medications as med (med.id)}
					{@const owner = companionName(med.companionId)}
					<option value={med.id}>{owner ? `${med.name} (${owner})` : med.name}</option>
				{/each}
			</Select>
		</div>
	{/if}

	<div class="flex justify-end">
		<Button
			type="button"
			variant="ghost"
			size="sm"
			class="text-muted-foreground hover:text-coral"
			disabled={!removable}
			aria-label={t(locale, 'quickLog.removeItem', { position: index + 1 })}
			onclick={onremove}
		>
			<Trash2 class="h-4 w-4" />
		</Button>
	</div>
</div>
