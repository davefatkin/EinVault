<script lang="ts">
	import { Paperclip } from '@lucide/svelte';
	import { t, getLocale } from '#lib/i18n/index.js';
	import type { SupplyEventView } from '#lib/supplies.js';

	// Opens a purchase's receipt in a new tab, so an open dialog keeps what was typed.
	let { receipt }: { receipt: NonNullable<SupplyEventView['receipt']> } = $props();
	const locale = getLocale();
</script>

<a
	href={receipt.url}
	target="_blank"
	rel="noopener"
	title={receipt.title}
	class="inline-flex items-center gap-1 text-primary hover:underline"
>
	<Paperclip class="h-3.5 w-3.5" aria-hidden="true" />{t(locale, 'page.supplies.receipt')}
</a>
