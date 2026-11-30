<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { renderMarkdown } from '#lib/markdown.js';
	import { isPreviewToggle, modKeyLabel } from '#lib/shortcuts.js';
	import { t, getLocale } from '#lib/i18n/index.js';

	interface Props {
		name: string;
		value?: string;
		placeholder?: string;
		class?: string;
		id?: string;
		rows?: number;
		oninput?: (e: Event) => void;
	}

	let {
		name,
		value = $bindable(''),
		placeholder = '',
		class: className = '',
		id,
		rows = 4,
		oninput
	}: Props = $props();
	const locale = getLocale();

	let mode = $state<'write' | 'preview'>('write');
	let textareaEl = $state<HTMLTextAreaElement | undefined>(undefined);
	let previewTabEl = $state<HTMLButtonElement | undefined>(undefined);
	let toggleShortcut = $state('Ctrl+P');
	onMount(() => {
		toggleShortcut = modKeyLabel(navigator.platform, 'P');
	});

	// Scoped to this editor: pages can hold several, and the journal day page
	// has its own window-level handler that must not also fire.
	async function onToggleKey(e: KeyboardEvent) {
		if (!isPreviewToggle(e)) return;
		e.preventDefault();
		e.stopPropagation();
		mode = mode === 'write' ? 'preview' : 'write';
		// The hidden textarea drops focus; park it where the next press lands.
		await tick();
		(mode === 'write' ? textareaEl : previewTabEl)?.focus();
	}

	let preview = $derived(mode === 'preview' && value ? renderMarkdown(value) : '');

	const fieldClass =
		'flex w-full rounded-xl border border-input bg-card px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50';
	// The preview renders block-level prose (paragraphs, <br>); `flex` would lay
	// those out as flex items (paragraphs pushed side by side / right-aligned).
	const previewClass = fieldClass.replace('flex ', 'block ');
</script>

<div class="space-y-1">
	<div class="flex gap-1 text-xs mb-1">
		<button
			type="button"
			onclick={() => (mode = 'write')}
			onkeydown={onToggleKey}
			class="px-2 py-0.5 rounded transition-colors
				{mode === 'write'
				? 'bg-primary/10 text-primary font-medium'
				: 'text-muted-foreground hover:text-foreground'}"
		>
			{t(locale, 'component.markdown.write')}
		</button>
		<button
			type="button"
			bind:this={previewTabEl}
			onclick={() => (mode = 'preview')}
			onkeydown={onToggleKey}
			class="px-2 py-0.5 rounded transition-colors
				{mode === 'preview'
				? 'bg-primary/10 text-primary font-medium'
				: 'text-muted-foreground hover:text-foreground'}"
		>
			{t(locale, 'component.markdown.preview')}
		</button>
		<span class="ml-auto hidden self-center text-muted-foreground sm:inline">
			{t(locale, 'component.markdown.toggleHint', { shortcut: toggleShortcut })}
		</span>
	</div>

	<!-- Textarea always in DOM for form submission -->
	<textarea
		bind:this={textareaEl}
		{id}
		{name}
		{placeholder}
		{rows}
		{oninput}
		onkeydown={onToggleKey}
		bind:value
		class="{fieldClass} resize-none font-mono {className}"
		style={mode === 'preview' ? 'display:none' : ''}></textarea>

	{#if mode === 'preview'}
		<div
			class="{previewClass} prose prose-sm dark:prose-invert max-w-none"
			style="min-height: {rows * 1.5}rem"
		>
			{#if value}
				<!-- eslint-disable-next-line svelte/no-at-html-tags -->
				{@html preview}
			{:else}
				<span class="italic text-muted-foreground">
					{t(locale, 'component.markdown.nothingToPreview')}
				</span>
			{/if}
		</div>
	{/if}

	<details class="group relative mt-1.5">
		<summary
			class="inline-flex cursor-pointer select-none list-none items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors [&::-webkit-details-marker]:hidden"
		>
			<svg
				xmlns="http://www.w3.org/2000/svg"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="2"
				stroke-linecap="round"
				stroke-linejoin="round"
				class="h-3 w-3 transition-transform group-open:rotate-90"
				aria-hidden="true"
			>
				<path d="m9 18 6-6-6-6" />
			</svg>
			{t(locale, 'component.markdown.markdownSupported')}
		</summary>
		<div
			class="absolute left-0 top-full z-20 mt-2 w-72 rounded-md border border-border bg-popover px-3 py-2.5 text-xs space-y-1.5 shadow-lg"
		>
			<div class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 items-baseline">
				<code class="font-mono text-[11px] text-foreground/70 whitespace-nowrap">**bold**</code>
				<span><strong>{t(locale, 'component.markdown.cheatsheet.bold')}</strong></span>

				<code class="font-mono text-[11px] text-foreground/70 whitespace-nowrap">_italic_</code>
				<span><em>{t(locale, 'component.markdown.cheatsheet.italic')}</em></span>

				<code class="font-mono text-[11px] text-foreground/70 whitespace-nowrap">## Heading</code>
				<span class="font-semibold text-sm">
					{t(locale, 'component.markdown.cheatsheet.heading')}
				</span>

				<code class="font-mono text-[11px] text-foreground/70 whitespace-nowrap">- item</code>
				<span>{t(locale, 'component.markdown.cheatsheet.bulletItem')}</span>

				<code class="font-mono text-[11px] text-foreground/70 whitespace-nowrap">1. item</code>
				<span>{t(locale, 'component.markdown.cheatsheet.numberedItem')}</span>

				<code class="font-mono text-[11px] text-foreground/70 whitespace-nowrap">&gt; note</code>
				<span class="border-l-2 border-border pl-2 text-muted-foreground">
					{t(locale, 'component.markdown.cheatsheet.blockquote')}
				</span>

				<code class="font-mono text-[11px] text-foreground/70 whitespace-nowrap">[text](url)</code>
				<span class="text-primary underline">
					{t(locale, 'component.markdown.cheatsheet.link')}
				</span>
			</div>
		</div>
	</details>
</div>
