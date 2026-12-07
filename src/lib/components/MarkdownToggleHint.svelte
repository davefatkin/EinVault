<script lang="ts">
	import { onMount } from 'svelte';
	import { KeyCombo } from '#lib/components/ui/kbd/index.js';
	import { t, getLocale } from '#lib/i18n/index.js';
	import { modKeys } from '#lib/shortcuts.js';
	import { cn } from '#lib/utils.js';

	interface Props {
		class?: string;
	}

	let { class: className }: Props = $props();
	const locale = getLocale();

	// Ctrl until mount: SSR has no navigator.
	let keys = $state(['Ctrl', 'P']);
	onMount(() => {
		keys = modKeys(navigator.platform, 'P');
	});

	// The translation places the shortcut; split around it to put keycaps there.
	const MARK = '\u0000';
	const [before, after = ''] = t(locale, 'component.markdown.toggleHint', { shortcut: MARK }).split(
		MARK
	);
</script>

<span class={cn('inline-flex items-center gap-1 text-muted-foreground', className)}>
	{before}<KeyCombo {keys} />{after}
</span>
