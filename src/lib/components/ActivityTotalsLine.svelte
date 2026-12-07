<script lang="ts">
	import LocalTime from '#lib/components/LocalTime.svelte';
	import { t, getLocale } from '#lib/i18n/index.js';
	import { formatMinutes } from '#lib/customActivities.js';

	interface Props {
		sessions: number;
		minutes: number;
		lastAt: Date | null;
	}

	let { sessions, minutes, lastAt }: Props = $props();
	const locale = getLocale();
</script>

{t(locale, sessions === 1 ? 'activities.sessions.one' : 'activities.sessions.other', {
	count: sessions
})}
{#if minutes > 0}
	· {formatMinutes(minutes)}
{/if}
{#if lastAt}
	· {t(locale, 'activities.lastOn')}
	<LocalTime date={lastAt} format="date" />
{/if}
