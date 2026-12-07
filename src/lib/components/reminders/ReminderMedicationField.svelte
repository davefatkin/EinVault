<script lang="ts">
	import { t, getLocale } from '#lib/i18n/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Select } from '#lib/components/ui/select/index.js';

	interface Props {
		idPrefix: string;
		options: { id: string; name: string; dose: string | null; ended: boolean }[];
		/** The form's live type value. */
		type: string;
		/** The reminder's current link, if any. */
		value: string | null;
		companionId: string;
	}

	let { idPrefix, options, type, value, companionId }: Props = $props();

	const locale = getLocale();

	// svelte-ignore state_referenced_locally
	let selected = $state(value ?? '');

	const visible = $derived(options.filter((o) => !o.ended || o.id === value));

	function optionLabel(o: Props['options'][number]) {
		const base = o.dose ? `${o.name} (${o.dose})` : o.name;
		return o.ended ? t(locale, 'page.reminders.medicationEnded', { name: base }) : base;
	}
</script>

{#if type === 'medication' || value}
	{#if visible.length === 0 && !value}
		<p class="text-sm text-muted-foreground">
			{t(locale, 'page.reminders.noMedications')}
			<a
				href="/{companionId}/medications"
				class="underline underline-offset-2 hover:text-foreground"
			>
				{t(locale, 'page.reminders.noMedicationsLink')}
			</a>
		</p>
	{:else}
		<div class="space-y-1.5">
			<Label for="{idPrefix}-medication">{t(locale, 'page.reminders.labelMedication')}</Label>
			<Select id="{idPrefix}-medication" name="medicationId" bind:value={selected}>
				<option value="">{t(locale, 'page.reminders.medicationNone')}</option>
				{#each visible as o (o.id)}
					<option value={o.id}>{optionLabel(o)}</option>
				{/each}
			</Select>
			{#if selected}
				<p class="text-xs text-muted-foreground">{t(locale, 'page.reminders.medicationHint')}</p>
			{/if}
		</div>
	{/if}
{/if}
