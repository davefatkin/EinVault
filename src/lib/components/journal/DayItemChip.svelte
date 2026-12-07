<script lang="ts">
	import { HeartPulse, Scale, FileText, Paperclip, Pill } from '@lucide/svelte';
	import { badgeVariants } from '#lib/components/ui/badge/index.js';
	import LocalTime from '#lib/components/LocalTime.svelte';
	import { cn } from '#lib/utils.js';
	import { t, getLocale } from '#lib/i18n/index.js';
	import {
		medicationHref,
		type DayItem,
		type DayItemDocument,
		type DayRecordItem
	} from '#lib/dayItems.js';

	interface Props {
		item: DayItem;
		companionId: string;
		onOpenRecord: (item: DayRecordItem) => void;
		onPreviewDocument: (doc: DayItemDocument) => void;
	}

	let { item, companionId, onOpenRecord, onPreviewDocument }: Props = $props();
	const locale = getLocale();

	// Outline badge tokens keep health records visually apart from the gold
	// activity pills. The visible text starts the accessible name; the kind
	// and attachment count follow as visually hidden text.
	const chipClass = cn(
		badgeVariants({ variant: 'outline' }),
		'max-w-full gap-1 font-medium hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'
	);
</script>

{#if item.kind === 'health'}
	<button
		type="button"
		class={chipClass}
		data-linked={item.fromLink ? 'true' : undefined}
		onclick={() => onOpenRecord(item)}
	>
		<HeartPulse class="h-3 w-3 shrink-0" aria-hidden="true" />
		<span class="max-w-48 truncate">
			{item.title}{#if item.fromLink}&nbsp;· <LocalTime date={item.at} format="date" />{/if}
		</span>
		<span class="sr-only">, {t(locale, 'page.journal.dayItem.health')}</span>
		{#if item.fromLink}<span class="sr-only">
				, {t(locale, 'page.journal.dayItem.linked')}
			</span>{/if}
		{#if item.documents.length > 0}
			<span
				class="inline-flex shrink-0 items-center gap-0.5 text-muted-foreground"
				aria-hidden="true"
			>
				<Paperclip class="h-3 w-3" />{item.documents.length}
			</span>
			<span class="sr-only">
				, {t(
					locale,
					item.documents.length === 1
						? 'page.journal.dayItem.attachments.one'
						: 'page.journal.dayItem.attachments.other',
					{ count: item.documents.length }
				)}
			</span>
		{/if}
	</button>
{:else if item.kind === 'weight'}
	<button type="button" class={chipClass} onclick={() => onOpenRecord(item)}>
		<Scale class="h-3 w-3 shrink-0" aria-hidden="true" />
		<span>{item.weight} {item.unit}</span>
		<span class="sr-only">, {t(locale, 'page.journal.dayItem.weight')}</span>
	</button>
{:else if item.kind === 'document'}
	<button type="button" class={chipClass} onclick={() => onPreviewDocument(item)}>
		<FileText class="h-3 w-3 shrink-0" aria-hidden="true" />
		<span class="max-w-48 truncate">
			{item.title}{#if item.eventTitle}&nbsp;· {item.eventTitle}{/if}
		</span>
		<span class="sr-only">, {t(locale, 'page.journal.dayItem.document')}</span>
	</button>
{:else if item.kind === 'dose'}
	<a href={medicationHref(companionId, item.medicationId)} class={chipClass}>
		<Pill class="h-3 w-3 shrink-0" aria-hidden="true" />
		<span class="max-w-48 truncate">{item.name}</span>
		{#if item.doses.length > 1}<span class="shrink-0">×{item.doses.length}</span>{/if}
		<span class="sr-only">
			, {t(
				locale,
				item.doses.length === 1
					? 'page.journal.dayItem.dose.one'
					: 'page.journal.dayItem.dose.other',
				{ count: item.doses.length }
			)}
		</span>
	</a>
{/if}
