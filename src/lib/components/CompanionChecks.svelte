<script lang="ts">
	import { t, getLocale } from '#lib/i18n/index.js';
	import type { CompanionOption } from '#lib/server/companion-options.js';

	// The pets a record is linked to, posted as `companionIds`. Seeded once from
	// `checkedIds`; parents key the form to start over.
	let {
		companions,
		checkedIds,
		legend
	}: {
		companions: CompanionOption[];
		checkedIds: string[];
		legend: string;
	} = $props();
	const locale = getLocale();

	// svelte-ignore state_referenced_locally
	const checked = new Set(checkedIds);
</script>

<fieldset class="space-y-2">
	<legend class="text-sm font-medium text-foreground">
		{legend}
	</legend>
	<div class="flex flex-wrap gap-x-5 gap-y-2">
		{#each companions as companion (companion.id)}
			<label class="flex cursor-pointer items-center gap-2 text-sm text-foreground">
				<input
					type="checkbox"
					name="companionIds"
					value={companion.id}
					checked={checked.has(companion.id)}
					class="rounded border-input"
				/>
				{companion.isActive
					? companion.name
					: t(locale, 'page.supplies.archivedPet', { name: companion.name })}
			</label>
		{/each}
	</div>
</fieldset>
