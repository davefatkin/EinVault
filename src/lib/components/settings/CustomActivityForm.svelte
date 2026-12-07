<script lang="ts">
	import { enhance } from '$app/forms';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import MarkdownTextarea from '#lib/components/MarkdownTextarea.svelte';
	import { t, getLocale } from '#lib/i18n/index.js';
	import {
		CUSTOM_ACTIVITY_NAME_MAX,
		CUSTOM_ACTIVITY_ICON_MAX,
		type CustomActivityOption
	} from '#lib/customActivities.js';

	interface Props {
		/** Present when editing; absent when creating. */
		activity?: CustomActivityOption;
		error?: string;
		oncancel?: () => void;
		ondone?: () => void;
	}

	let { activity, error, oncancel, ondone }: Props = $props();
	const locale = getLocale();
	const uid = $props.id();

	// svelte-ignore state_referenced_locally
	let instructions = $state(activity?.instructions ?? '');
</script>

<form
	method="POST"
	action={activity ? '?/update' : '?/create'}
	use:enhance={() =>
		async ({ result, update }) => {
			await update({ reset: !activity });
			if (result.type === 'success') {
				instructions = '';
				ondone?.();
			}
		}}
	class="space-y-4"
>
	{#if activity}
		<input type="hidden" name="id" value={activity.id} />
	{/if}
	{#if error}
		<div
			role="alert"
			class="rounded-lg border border-coral/30 bg-coral/10 px-4 py-3 text-sm text-coral"
		>
			{error}
		</div>
	{/if}

	<div class="grid gap-4 sm:grid-cols-[1fr_8rem]">
		<div class="space-y-1.5">
			<Label for="{uid}-name">{t(locale, 'activities.nameLabel')}</Label>
			<Input
				id="{uid}-name"
				name="name"
				required
				maxlength={CUSTOM_ACTIVITY_NAME_MAX}
				value={activity?.name ?? ''}
				placeholder={t(locale, 'activities.namePlaceholder')}
			/>
		</div>
		<div class="space-y-1.5">
			<Label for="{uid}-icon">{t(locale, 'activities.iconLabel')}</Label>
			<Input
				id="{uid}-icon"
				name="icon"
				maxlength={CUSTOM_ACTIVITY_ICON_MAX}
				value={activity?.icon ?? ''}
				placeholder="👃"
				aria-describedby="{uid}-icon-hint"
			/>
			<p id="{uid}-icon-hint" class="text-xs text-muted-foreground">
				{t(locale, 'activities.iconHint')}
			</p>
		</div>
	</div>

	<div class="space-y-1.5">
		<Label for="{uid}-instructions">{t(locale, 'activities.instructionsLabel')}</Label>
		<MarkdownTextarea
			id="{uid}-instructions"
			name="instructions"
			bind:value={instructions}
			placeholder={t(locale, 'activities.instructionsPlaceholder')}
		/>
	</div>

	<label class="flex items-center gap-2 text-sm">
		<input
			type="checkbox"
			name="hasDuration"
			checked={activity?.hasDuration ?? true}
			class="h-4 w-4 accent-primary"
		/>
		{t(locale, 'activities.hasDurationLabel')}
	</label>

	<div class="flex gap-2">
		<Button type="submit" size="sm">
			{activity ? t(locale, 'common.save') : t(locale, 'activities.add')}
		</Button>
		{#if oncancel}
			<Button type="button" variant="outline" size="sm" onclick={oncancel}>
				{t(locale, 'common.cancel')}
			</Button>
		{/if}
	</div>
</form>
