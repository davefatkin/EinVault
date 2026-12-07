<script lang="ts">
	import Kbd from './kbd.svelte';
	import { t, getLocale, type MessageKey } from '#lib/i18n/index.js';
	import { SPACE_KEY, SPOKEN_KEY_MESSAGES } from '#lib/shortcuts.js';

	interface Props {
		/** Keys in order, as returned by modKeys or emojiPickerKeys. */
		keys: string[];
	}

	let { keys }: Props = $props();
	const locale = getLocale();
	const spoken: Record<string, MessageKey | undefined> = SPOKEN_KEY_MESSAGES;
</script>

<!-- Symbols like ⌘ are read literally by screen readers, so they also carry a
     spoken name; Space is shown as a translated word. -->
<span class="inline-flex items-center gap-1">
	{#each keys as key, i (i)}
		{#if i > 0}<span aria-hidden="true">+</span>{/if}
		{@const name = spoken[key]}
		{#if key === SPACE_KEY && name}
			<Kbd>{t(locale, name)}</Kbd>
		{:else if name}
			<Kbd><span aria-hidden="true">{key}</span><span class="sr-only">{t(locale, name)}</span></Kbd>
		{:else}
			<Kbd>{key}</Kbd>
		{/if}
	{/each}
</span>
