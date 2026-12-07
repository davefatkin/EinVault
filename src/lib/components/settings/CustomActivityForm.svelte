<script lang="ts">
	import { onMount } from 'svelte';
	import { enhance } from '$app/forms';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Kbd } from '#lib/components/ui/kbd/index.js';
	import { emojiPickerKeys, SPACE_KEY, SPOKEN_KEY_MESSAGES } from '#lib/shortcuts.js';
	import MarkdownTextarea from '#lib/components/MarkdownTextarea.svelte';
	import { t, getLocale } from '#lib/i18n/index.js';
	import {
		CUSTOM_ACTIVITY_NAME_MAX,
		CUSTOM_ACTIVITY_ICON_MAX,
		SUGGESTED_ACTIVITY_ICONS,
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

	// The posted icon. A suggestion sets it with one tap; the "Other" box takes
	// any emoji and starts filled when the saved icon isn't a suggestion.
	const suggested: readonly string[] = SUGGESTED_ACTIVITY_ICONS;
	// svelte-ignore state_referenced_locally
	let icon = $state(activity?.icon ?? '');
	// svelte-ignore state_referenced_locally
	let otherIcon = $state(activity?.icon && !suggested.includes(activity.icon) ? activity.icon : '');

	// The system emoji picker's keys, shown where there is a standard one.
	let pickerKeys = $state<string[] | null>(null);
	onMount(() => {
		pickerKeys = emojiPickerKeys(navigator.platform, navigator.maxTouchPoints);
	});
</script>

<form
	method="POST"
	action={activity ? '?/update' : '?/create'}
	use:enhance={() =>
		async ({ result, update }) => {
			await update({ reset: !activity });
			if (result.type === 'success') {
				instructions = '';
				icon = '';
				otherIcon = '';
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

	<fieldset class="space-y-2">
		<legend class="text-sm font-medium">{t(locale, 'activities.iconLabel')}</legend>
		<input type="hidden" name="icon" value={icon} />
		<!-- The radios only drive the hidden icon field. The shared name keeps arrow-key
		     grouping; pointing form at an id that doesn't exist keeps them out of the post. -->
		<div class="flex flex-wrap gap-1.5">
			{#each ['', ...suggested] as choice (choice)}
				<label
					class="flex h-9 min-w-9 cursor-pointer items-center justify-center rounded-lg border border-border px-2 text-lg transition-colors hover:bg-muted has-checked:border-primary has-checked:bg-primary/10 has-checked:ring-2 has-checked:ring-primary/40 has-focus-visible:ring-2 has-focus-visible:ring-ring"
				>
					<input
						type="radio"
						name="{uid}-icon-choice"
						form="{uid}-no-form"
						value={choice}
						bind:group={icon}
						onchange={() => (otherIcon = '')}
						class="sr-only"
					/>
					{#if choice}
						{choice}
					{:else}
						<span class="text-sm text-muted-foreground">{t(locale, 'activities.iconNone')}</span>
					{/if}
				</label>
			{/each}
		</div>
		<div class="flex flex-wrap items-center gap-x-3 gap-y-1">
			<Label for="{uid}-icon-other" class="text-sm font-normal text-muted-foreground">
				{t(locale, 'activities.iconOtherLabel')}
			</Label>
			<Input
				id="{uid}-icon-other"
				class="w-20 text-center text-lg"
				maxlength={CUSTOM_ACTIVITY_ICON_MAX}
				bind:value={otherIcon}
				oninput={() => (icon = otherIcon.trim())}
				aria-describedby={pickerKeys ? `${uid}-icon-hint` : undefined}
			/>
			{#if pickerKeys}
				<p id="{uid}-icon-hint" class="flex items-center gap-1 text-xs text-muted-foreground">
					{t(locale, 'activities.iconPickerKeys')}
					{#each pickerKeys as key, i (key)}
						{#if i > 0}<span aria-hidden="true">+</span>{/if}
						{@const spoken = SPOKEN_KEY_MESSAGES[key as keyof typeof SPOKEN_KEY_MESSAGES]}
						{#if key === SPACE_KEY}
							<Kbd>{t(locale, 'common.keySpace')}</Kbd>
						{:else if spoken}
							<Kbd>
								<span aria-hidden="true">{key}</span><span class="sr-only">
									{t(locale, spoken)}
								</span>
							</Kbd>
						{:else}
							<Kbd>{key}</Kbd>
						{/if}
					{/each}
				</p>
			{/if}
		</div>
	</fieldset>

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
