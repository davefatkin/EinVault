<script lang="ts">
	import type { PageData, ActionData } from './$types';
	import { renderMarkdown, stripMarkdown } from '#lib/markdown.js';
	import { isPreviewToggle, modKeyLabel } from '#lib/shortcuts.js';
	import { onMount, tick } from 'svelte';
	import { goto, refreshAll } from '$app/navigation';
	import { page } from '$app/state';
	import { stripUrlParams } from '#lib/stripUrlParams.js';
	import { enhance } from '$app/forms';
	import MarkdownTextarea from '#lib/components/MarkdownTextarea.svelte';
	import MediaManager from '#lib/components/MediaManager.svelte';
	import { canModifyMedia } from '#lib/permissions.js';
	import type { MediaItem } from '#lib/media.js';
	import { journalMediaApi } from '#lib/mediaApi.js';
	import { formatYmd, localDateISO } from '#lib/date.js';
	import { createJournalAutosave } from '#lib/journalAutosave.svelte.js';
	import LocalTime from '#lib/components/LocalTime.svelte';
	import ConfirmDialog from '#lib/components/ConfirmDialog.svelte';
	import {
		Trash2,
		ChevronLeft,
		ChevronRight,
		Calendar,
		Plus,
		Pencil,
		NotebookPen,
		Activity,
		Link2,
		Unlink,
		HeartPulse,
		Bandage,
		Scale,
		Upload,
		FileText
	} from '@lucide/svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import SubtypePills from '#lib/components/log/SubtypePills.svelte';
	import ActivityTypePills from '#lib/components/log/ActivityTypePills.svelte';
	import ActivityDetailModal from '#lib/components/log/ActivityDetailModal.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import ByLine from '#lib/components/ByLine.svelte';
	import ActionMenu, { type ActionMenuItem } from '#lib/components/ActionMenu.svelte';
	import DayLinkHealthPanel from '#lib/components/journal/DayLinkHealthPanel.svelte';
	import DayHealthRecords from '#lib/components/journal/DayHealthRecords.svelte';
	import PaperlessPicker from '#lib/components/PaperlessPicker.svelte';
	import { uploadDocument, importFromPaperless, DOCUMENT_ACCEPT } from '#lib/documentsApi.js';
	import DocumentPreview from '#lib/components/DocumentPreview.svelte';
	import HealthDetailModal from '#lib/components/health/HealthDetailModal.svelte';
	import IncidentFormModal from '#lib/components/incidents/IncidentFormModal.svelte';
	import { incidentPath } from '#lib/incidents.js';
	import DayHealthEventModal from '#lib/components/journal/DayHealthEventModal.svelte';
	import DayWeightModal from '#lib/components/journal/DayWeightModal.svelte';
	import {
		documentUrl,
		healthRecordHref,
		type DayItemDocument,
		type DayRecordItem
	} from '#lib/dayItems.js';
	import { SvelteDate } from 'svelte/reactivity';
	import { localDatetimes } from '#lib/actions/localDatetimes.js';
	import { t, getLocale } from '#lib/i18n/index.js';
	import {
		moodOptions,
		activityDisplayLabel,
		customActivityDisplayIcon,
		ACTIVITY_HAS_DURATION
	} from '#lib/i18n/labels.js';
	import type { DailyEventType } from '#lib/activityTypes.js';
	import {
		SPECIES_ACTIVITY_TYPES,
		defaultActivityType,
		isActivityAllowed,
		subtypesKeepingSaved,
		toSpecies
	} from '#lib/species.js';

	let { data, form }: { data: PageData; form: ActionData } = $props();
	const locale = getLocale();

	let media = $state<MediaItem[]>([]);
	let companion = $derived(data.companion);
	let previewDoc = $state<DayItemDocument | null>(null);
	let detailRecord = $state<DayRecordItem | null>(null);
	let showLinkForm = $state(false);
	const canEditRecords = $derived(companion.isActive !== false);

	// Incidents open their own page. One linked to this day keeps the detail
	// modal while records can be edited: its Unlink button lives there.
	function openRecord(item: DayRecordItem) {
		if (
			item.kind === 'health' &&
			item.type === 'incident' &&
			!(item.linkedHere && canEditRecords)
		) {
			goto(incidentPath(companion.id, item.id));
			return;
		}
		detailRecord = item;
	}

	let showHealthModal = $state(false);
	let showWeightModal = $state(false);
	let showIncidentModal = $state(false);

	let docInput = $state<HTMLInputElement | null>(null);
	let uploadingDocs = $state(false);
	let docFailures = $state<{ name: string; message: string }[]>([]);
	let paperlessOpen = $state(false);
	let paperlessError = $state<string | null>(null);
	let filedUnder = $state<string | null>(null);

	async function uploadDocs(files: FileList | null) {
		if (uploadingDocs || !files || files.length === 0) return;
		const companionId = data.companion.id;
		const date = data.date;
		uploadingDocs = true;
		docFailures = [];
		filedUnder = null;
		const failed: { name: string; message: string }[] = [];
		try {
			for (const file of Array.from(files)) {
				const r = await uploadDocument(companionId, file, { documentDate: date }, locale);
				if (!r.ok) failed.push({ name: file.name, message: r.message });
			}
			await refreshAll();
		} finally {
			if (docInput) docInput.value = '';
			uploadingDocs = false;
			if (data.companion.id === companionId && data.date === date) docFailures = failed;
		}
	}

	async function pickFromPaperless(paperlessId: number) {
		paperlessError = null;
		filedUnder = null;
		const r = await importFromPaperless(data.companion.id, paperlessId, locale);
		if (!r.ok) {
			paperlessError = r.message;
			return;
		}
		paperlessOpen = false;
		// Undated imports land on their upload day, the server's today.
		const day = r.value.documentDate ?? data.today;
		if (day !== data.date) filedUnder = day;
		await refreshAll();
	}

	// Items for the Health records + Add menu.
	let addItems = $derived<ActionMenuItem[]>([
		{
			label: t(locale, 'page.journal.day.addHealthEvent'),
			icon: HeartPulse,
			onselect: () => (showHealthModal = true)
		},
		{
			label: t(locale, 'page.journal.day.addWeight'),
			icon: Scale,
			onselect: () => (showWeightModal = true)
		},
		{
			label: t(locale, 'page.journal.day.addIncident'),
			icon: Bandage,
			onselect: () => (showIncidentModal = true)
		},
		{
			label: t(locale, 'page.documents.upload'),
			icon: Upload,
			onselect: () => docInput?.click()
		},
		...(data.paperlessEnabled
			? [
					{
						label: t(locale, 'paperless.picker.button'),
						icon: FileText,
						onselect: () => (paperlessOpen = true)
					}
				]
			: []),
		{
			label: t(locale, 'page.journal.day.linkHealthEvent'),
			icon: Link2,
			separated: true,
			onselect: () => (showLinkForm = true)
		}
	]);

	let body = $state('');
	let mood = $state('');
	let viewMode = $state<'write' | 'preview'>('write');
	const autosave = createJournalAutosave({
		action: () => `/${data.companion.id}/journal/${data.date}?/save`,
		fields: () => ({ body, mood })
	});

	// bind:this targets must be $state in Svelte 5
	let textareaEl = $state<HTMLTextAreaElement | undefined>(undefined);
	let toggleShortcut = $state('Ctrl+P');
	onMount(() => {
		toggleShortcut = modKeyLabel(navigator.platform, 'P');
	});
	let datePickerEl = $state<HTMLInputElement | undefined>(undefined);

	// Copy the server copy into the editor only when the companion or date changes. Any other
	// refresh (an action, refreshAll) would otherwise overwrite text that is
	// typed but not yet saved, or a draft whose save failed.
	const dayKey = () => `${data.companion.id}:${data.date}`;
	let syncedKey = '';
	$effect(() => {
		media = [...(data.photos ?? [])];
		const key = dayKey();
		if (key === syncedKey) return;
		syncedKey = key;
		// A Back gesture can change the day under an open overlay; close them
		// so nothing posts to, or sits over, the new day.
		showHealthModal = false;
		showWeightModal = false;
		showIncidentModal = false;
		paperlessOpen = false;
		showLinkForm = false;
		detailRecord = null;
		previewDoc = null;
		showActivityForm = false;
		resetActivityDraft();
		editingActivityId = null;
		detailEvent = null;
		confirmOpen = false;
		confirmAction = null;
		// The ?media= deep-link effect below runs after this one and can reopen it.
		lightboxOpen = false;
		docFailures = [];
		paperlessError = null;
		filedUnder = null;
		body = data.entry?.body ?? '';
		mood = data.entry?.mood ?? '';
		autosave.reset();
	});

	let renderedMarkdown = $derived(renderMarkdown(body || '*Nothing written yet.*'));

	const MOODS = moodOptions(locale);

	function prevDate(d: string) {
		const dt = new SvelteDate(d + 'T00:00:00');
		dt.setDate(dt.getDate() - 1);
		return localDateISO(dt);
	}
	function nextDate(d: string) {
		const dt = new SvelteDate(d + 'T00:00:00');
		dt.setDate(dt.getDate() + 1);
		return localDateISO(dt);
	}
	function formatDisplayDate(d: string) {
		return (
			formatYmd(d, locale, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }) ?? d
		);
	}

	let isNextDisabled = $derived(data.date >= data.today);

	let mediaApi = $derived(journalMediaApi(data.companion.id, data.date, locale));

	// Lightbox state, bound into MediaManager so the deep link below can open it.
	let lightboxOpen = $state(false);
	let lightboxIndex = $state(0);

	// Deep-link: ?media={id} opens the lightbox at that item. Re-fires for a
	// different id/date (the page component is reused across date navigations),
	// idempotent for the same one. Wait until `media` has loaded (a sibling
	// effect fills it from data.photos) so we don't strip the param before the
	// item can resolve, then resolve + strip exactly once per id.
	let lastDeepLinkId = '';
	$effect(() => {
		const mediaId = page.url.searchParams.get('media');
		if (!mediaId || mediaId === lastDeepLinkId) return;
		if (media.length === 0) return;
		lastDeepLinkId = mediaId;
		const idx = media.findIndex((m) => m.id === mediaId);
		if (idx !== -1) {
			lightboxIndex = idx;
			lightboxOpen = true;
		}
		tick().then(() => stripUrlParams('media'));
	});

	function handleKeydown(e: KeyboardEvent) {
		if (isPreviewToggle(e)) {
			e.preventDefault();
			viewMode = viewMode === 'write' ? 'preview' : 'write';
			if (viewMode === 'write') tick().then(() => textareaEl?.focus());
		}
	}

	// Activity log
	let species = $derived(toSpecies(companion.species));

	function localDatetimeISO(d = new Date()) {
		const p = (n: number) => String(n).padStart(2, '0');
		return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
	}

	// Default loggedAt to noon on the viewed date (sensible for past dates)
	function defaultLoggedAt() {
		const d = new Date(data.date + 'T12:00:00');
		return localDatetimeISO(data.isToday ? new Date() : d);
	}

	// The viewed day at the current local time of day.
	function dayAtNow() {
		const [y, m, d] = data.date.split('-').map(Number);
		const now = new Date();
		return new Date(y, m - 1, d, now.getHours(), now.getMinutes());
	}

	let showActivityForm = $state(false);
	// svelte-ignore state_referenced_locally
	let selectedType = $state<string>(defaultActivityType(species));
	// This page isn't remounted when the companion switcher changes the route
	// param, so fall back to the new species' default if the pick doesn't fit.
	$effect(() => {
		if (!isActivityAllowed(species, selectedType)) selectedType = defaultActivityType(species);
	});
	let selectedCustomActivityId = $state<string | null>(null);
	let selectedCustomActivity = $derived(
		data.customActivities.find((activity) => activity.id === selectedCustomActivityId) ?? null
	);
	$effect(() => {
		if (selectedType !== 'other' && selectedCustomActivityId) selectedCustomActivityId = null;
	});
	let hasDuration = $derived(
		selectedCustomActivity !== null ||
			(ACTIVITY_HAS_DURATION[selectedType as DailyEventType] ?? false)
	);
	let duration = $state('');
	let addActivitySubtypes = $state<string[]>([]);
	let siblingCompanions = $derived(
		data.companions.filter(
			(c) =>
				c.id !== data.companion.id &&
				c.isActive &&
				isActivityAllowed(toSpecies(c.species), selectedType)
		)
	);
	let selectedAdditionalIds = $state<string[]>([]);
	function resetActivityDraft() {
		selectedType = defaultActivityType(species);
		selectedCustomActivityId = null;
		addActivitySubtypes = [];
		selectedAdditionalIds = [];
		duration = '';
	}
	// Drop "also log for" picks that can't take the newly selected type.
	$effect(() => {
		const kept = selectedAdditionalIds.filter((id) => siblingCompanions.some((c) => c.id === id));
		if (kept.length !== selectedAdditionalIds.length) selectedAdditionalIds = kept;
	});

	let editingActivityId = $state<string | null>(null);
	// svelte-ignore state_referenced_locally
	let editActivityType = $state<string>(defaultActivityType(species));
	// The edited event's saved type, kept pickable even when the species no
	// longer allows it (logged before a species change).
	let editActivityOriginalType = $state<string | null>(null);
	let editActivitySubtypes = $state<string[]>([]);
	let editActivityHasDuration = $derived(
		ACTIVITY_HAS_DURATION[editActivityType as DailyEventType] ?? false
	);

	function startEditActivity(event: (typeof data.dailyEvents)[0]) {
		editingActivityId = event.id;
		editActivityType = event.type;
		editActivityOriginalType = event.type;
		editActivitySubtypes = event.subtypes ?? [];
	}

	let confirmOpen = $state(false);
	let confirmAction = $state<(() => void) | null>(null);
	function openConfirm(action: () => void) {
		confirmAction = action;
		confirmOpen = true;
	}

	let deleteActivityId = $state('');
	let deleteActivityForm = $state<HTMLFormElement | null>(null);

	// Activity detail modal (shared component owns focus/escape/backdrop).
	let detailEvent = $state<(typeof data.dailyEvents)[0] | null>(null);

	function openActivityDetail(event: (typeof data.dailyEvents)[0]) {
		detailEvent = event;
	}

	function closeActivityDetail() {
		detailEvent = null;
	}
</script>

<svelte:head>
	<title>{t(locale, 'page.journal.title')} | {companion.name} | EinVault</title>
</svelte:head>

<svelte:window onkeydown={handleKeydown} onfocus={() => autosave.retryAfterSignIn()} />

<!-- Activity detail modal -->
{#if detailEvent}
	<ActivityDetailModal event={detailEvent} onclose={closeActivityDetail} {species}>
		{#snippet footer()}
			<Button
				variant="soft"
				size="sm"
				onclick={() => {
					const ev = detailEvent;
					closeActivityDetail();
					if (ev) startEditActivity(ev);
				}}
			>
				<Pencil class="h-3.5 w-3.5 mr-1.5" />
				{t(locale, 'common.edit')}
			</Button>
		{/snippet}
	</ActivityDetailModal>
{/if}

<div class="max-w-3xl mx-auto pb-24 md:pb-0">
	<div class="space-y-6">
		<!-- Back to journal -->
		<div>
			<a
				href="/{companion.id}/journal"
				class="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
			>
				<ChevronLeft class="h-3.5 w-3.5" />
				{t(locale, 'page.journal.title')}
			</a>
		</div>

		<!-- Date nav + autosave; on mobile the status gets its own line, kept even
		     when empty so the editor doesn't jump on every save -->
		<div class="flex flex-wrap items-center justify-between gap-y-1">
			<div class="flex items-center gap-2">
				<a
					href="/{companion.id}/journal/{prevDate(data.date)}"
					aria-label={t(locale, 'aria.previousDay')}
					class="inline-flex items-center justify-center rounded-md h-8 w-8 text-sm font-medium transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
				>
					<ChevronLeft class="h-4 w-4" />
				</a>
				<div>
					<h1 class="font-display font-semibold text-foreground">{formatDisplayDate(data.date)}</h1>
				</div>
				<a
					href="/{companion.id}/journal/{nextDate(data.date)}"
					aria-label={t(locale, 'aria.nextDay')}
					class="inline-flex items-center justify-center rounded-md h-8 w-8 text-sm font-medium transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring {isNextDisabled
						? 'opacity-30 pointer-events-none'
						: ''}"
				>
					<ChevronRight class="h-4 w-4" />
				</a>
				<!-- Calendar picker -->
				<div class="relative">
					<button
						type="button"
						onclick={() => datePickerEl?.showPicker()}
						class="inline-flex items-center justify-center rounded-md h-8 w-8 text-sm font-medium transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
						title="Go to date"
					>
						<Calendar class="h-4 w-4" />
					</button>
					<input
						bind:this={datePickerEl}
						id="datePicker"
						type="date"
						value={data.date}
						max={data.today}
						onchange={(e) => {
							const v = (e.target as HTMLInputElement).value;
							if (v) goto(`/${companion.id}/journal/${v}`);
						}}
						class="sr-only"
					/>
				</div>
				{#if data.isToday}
					<span class="text-xs font-medium px-2 py-1 text-primary">
						{t(locale, 'page.journal.today')}
					</span>
				{:else}
					<a
						href="/{companion.id}/journal/{data.today}"
						class="inline-flex items-center gap-0.5 rounded-md px-2 py-1 text-xs font-medium transition-colors hover:bg-accent hover:text-accent-foreground"
					>
						{t(locale, 'page.journal.today')}
						<ChevronRight class="h-3.5 w-3.5" />
					</a>
				{/if}
			</div>
			<div class="flex min-h-5 basis-full items-center justify-end gap-3 sm:ml-auto sm:basis-auto">
				<!-- Save status (inline, right of date nav) -->
				<div class="flex items-center gap-2 text-sm shrink-0">
					{#if autosave.status === 'saving'}
						<span class="animate-pulse text-muted-foreground">
							{t(locale, 'page.journal.day.savingStatus')}
						</span>
					{:else if autosave.status === 'saved'}
						<span class="text-green-600 dark:text-green-400">
							{t(locale, 'page.journal.day.savedStatus')}
						</span>
					{:else if autosave.status === 'error'}
						<span class="text-red-500">{t(locale, 'page.journal.day.saveFailedStatus')}</span>
						<button
							type="button"
							onclick={() => autosave.saveNow()}
							class="text-xs text-red-500 underline hover:no-underline"
						>
							{t(locale, 'page.journal.day.saveFailedRetry')}
						</button>
					{:else if autosave.status === 'signedOut'}
						<span class="text-red-500">{t(locale, 'page.journal.signedOutStatus')}</span>
						<a
							href="/auth/login"
							target="_blank"
							rel="noopener"
							class="text-xs text-red-500 underline hover:no-underline"
						>
							{t(locale, 'page.journal.signInToSave')}
						</a>
					{/if}
				</div>
				<span class="hidden items-center gap-1 sm:flex">
					<ByLine
						user={data.entry?.logger}
						updater={data.entry?.updatedBy && data.entry.updatedBy !== data.entry.loggedBy
							? data.entry.updater
							: null}
						variant="inline"
						class="ml-0"
					/>
				</span>
			</div>
		</div>
		<div class="flex items-center gap-1 sm:hidden">
			<ByLine
				user={data.entry?.logger}
				updater={data.entry?.updatedBy && data.entry.updatedBy !== data.entry.loggedBy
					? data.entry.updater
					: null}
				variant="inline"
				class="ml-0"
			/>
		</div>

		<!-- Mood -->
		<div>
			<div class="flex items-center gap-2">
				<span class="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
					{t(locale, 'page.journal.day.mood')}
				</span>
				<div
					role="group"
					aria-label={t(locale, 'page.journal.day.moodQuestion', { name: companion.name })}
					class="flex gap-1"
				>
					{#each MOODS as m (m.value)}
						<button
							type="button"
							onclick={() => {
								mood = mood === m.value ? '' : m.value;
								autosave.schedule();
							}}
							title={m.label}
							aria-pressed={mood === m.value}
							class="text-xl leading-none p-1.5 rounded-lg transition-all
							{mood === m.value ? 'bg-primary/10 ring-1 ring-primary/30' : 'opacity-40 hover:opacity-80'}"
						>
							{m.icon}
						</button>
					{/each}
				</div>
			</div>
		</div>

		<!-- Note editor -->
		<div class="space-y-2">
			<p class="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
				{t(locale, 'page.journal.day.write')}
			</p>
			<div class="rounded-lg border border-input bg-card overflow-hidden">
				<div class="flex items-center justify-between px-3 py-1.5 border-b border-border">
					<div class="flex gap-0.5">
						<button
							type="button"
							onclick={() => {
								viewMode = 'write';
								tick().then(() => textareaEl?.focus());
							}}
							class="px-3 py-1 rounded-md text-sm font-medium transition-colors {viewMode ===
							'write'
								? 'bg-accent text-foreground'
								: 'text-muted-foreground hover:text-foreground'}"
						>
							{t(locale, 'page.journal.day.write')}
						</button>
						<button
							type="button"
							onclick={() => (viewMode = 'preview')}
							class="px-3 py-1 rounded-md text-sm font-medium transition-colors {viewMode ===
							'preview'
								? 'bg-accent text-foreground'
								: 'text-muted-foreground hover:text-foreground'}"
						>
							{t(locale, 'page.journal.day.preview')}
						</button>
					</div>
					<div class="hidden sm:flex items-center gap-3">
						<span class="text-xs text-muted-foreground">
							{t(locale, 'component.markdown.toggleHint', { shortcut: toggleShortcut })}
						</span>
						<details class="group relative">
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
								Markdown supported
							</summary>
							<div
								class="absolute right-0 top-full z-20 mt-2 w-72 rounded-md border border-border bg-popover px-3 py-2.5 text-xs space-y-1.5 shadow-lg"
							>
								<div class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 items-baseline">
									<code class="font-mono text-[11px] text-foreground/70 whitespace-nowrap">
										**bold**
									</code>
									<span><strong>bold</strong></span>

									<code class="font-mono text-[11px] text-foreground/70 whitespace-nowrap">
										_italic_
									</code>
									<span><em>italic</em></span>

									<code class="font-mono text-[11px] text-foreground/70 whitespace-nowrap">
										## Heading
									</code>
									<span class="font-semibold text-sm">Heading</span>

									<code class="font-mono text-[11px] text-foreground/70 whitespace-nowrap">
										- item
									</code>
									<span>bullet list item</span>

									<code class="font-mono text-[11px] text-foreground/70 whitespace-nowrap">
										1. item
									</code>
									<span>numbered list item</span>

									<code class="font-mono text-[11px] text-foreground/70 whitespace-nowrap">
										&gt; note
									</code>
									<span class="border-l-2 border-border pl-2 text-muted-foreground">note</span>

									<code class="font-mono text-[11px] text-foreground/70 whitespace-nowrap">
										[text](url)
									</code>
									<span class="text-primary underline">link text</span>
								</div>
							</div>
						</details>
					</div>
				</div>

				{#if viewMode === 'write'}
					<textarea
						bind:this={textareaEl}
						bind:value={body}
						oninput={() => autosave.schedule()}
						placeholder={t(locale, 'page.journal.day.writePlaceholder', { name: companion.name })}
						dir="ltr"
						class="w-full min-h-[360px] resize-none p-4 text-sm font-mono leading-relaxed bg-transparent text-foreground placeholder:text-muted-foreground focus:outline-none"
						spellcheck="true"></textarea>
				{:else}
					<div
						class="prose prose-sm dark:prose-invert max-w-none p-4 min-h-[360px] text-foreground"
					>
						{@html renderedMarkdown}
					</div>
				{/if}
			</div>
		</div>

		<!-- Photos & Videos -->
		<!-- Remount per day, so its delete confirm, caption editor and Immich
		     picker never carry over to another day or companion. -->
		{#key dayKey()}
			<MediaManager
				bind:items={media}
				api={mediaApi}
				max={data.maxDailyMedia}
				canModify={(item) => canModifyMedia(data.user, item)}
				immichEnabled={data.immichEnabled ?? false}
				uploadMaxMb={data.uploadMaxMb}
				videoMaxMb={data.videoMaxMb}
				title={t(locale, 'media.title')}
				bind:lightboxOpen
				bind:lightboxIndex
			/>
		{/key}

		<!-- Activities -->
		<div class="space-y-2">
			<div class="flex items-center justify-between">
				<p class="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
					{t(locale, 'page.journal.day.activitiesTitle')}
				</p>
				<button
					onclick={() => (showActivityForm = !showActivityForm)}
					class="inline-flex items-center gap-1.5 rounded-md border border-input bg-background px-3 py-1.5 text-sm font-medium shadow-sm transition-colors hover:bg-accent"
				>
					{#if showActivityForm}{t(locale, 'common.cancel')}{:else}<Plus class="h-3.5 w-3.5" />
						{t(locale, 'page.journal.day.logActivity')}{/if}
				</button>
			</div>

			{#if showActivityForm}
				<div class="rounded-lg border border-border px-5 py-4 animate-slide-up">
					<form
						method="POST"
						action="?/addActivity"
						use:localDatetimes
						use:enhance={() => {
							const key = dayKey();
							return ({ update }) => {
								update();
								// A late response after a day change must not close the new day's form.
								if (key !== dayKey()) return;
								showActivityForm = false;
								resetActivityDraft();
							};
						}}
						class="space-y-4"
					>
						<ActivityTypePills
							types={SPECIES_ACTIVITY_TYPES[species]}
							bind:selected={selectedType}
							{species}
							legend={t(locale, 'page.journal.day.activityType')}
							compact
						/>
						{#if data.customActivities.length > 0}
							<fieldset class="space-y-1.5">
								<legend class="text-sm font-medium text-foreground">
									{t(locale, 'page.log.customActivitiesLabel')}
								</legend>
								<div class="flex flex-wrap gap-2">
									{#each data.customActivities as activity (activity.id)}
										<button
											type="button"
											onclick={() => {
												selectedType = 'other';
												selectedCustomActivityId = activity.id;
												addActivitySubtypes = [];
											}}
											class="rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors {selectedCustomActivityId ===
											activity.id
												? 'border-primary bg-primary/10 text-primary ring-1 ring-inset ring-primary/40'
												: 'border-border text-muted-foreground hover:text-foreground'}"
										>
											{activity.name}
										</button>
									{/each}
								</div>
							</fieldset>
						{/if}
						{#if selectedCustomActivityId}
							<input type="hidden" name="customActivityId" value={selectedCustomActivityId} />
						{/if}
						<SubtypePills type={selectedType} bind:selected={addActivitySubtypes} {species} />
						{#if siblingCompanions.length > 0}
							<fieldset class="space-y-1.5">
								<legend class="text-sm font-medium text-foreground">
									{t(locale, 'page.log.alsoLogFor')}
								</legend>
								<p class="text-xs text-muted-foreground">
									{t(locale, 'page.log.alsoLogForHint')}
								</p>
								<div class="flex flex-wrap gap-2">
									{#each siblingCompanions as sibling (sibling.id)}
										{@const checked = selectedAdditionalIds.includes(sibling.id)}
										<label class="cursor-pointer">
											<input
												type="checkbox"
												name="additionalCompanionIds"
												value={sibling.id}
												bind:group={selectedAdditionalIds}
												class="sr-only"
											/>
											<span
												class="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors cursor-pointer {checked
													? 'bg-primary/10 border-primary/30 text-primary'
													: 'border-border text-muted-foreground hover:text-foreground'}"
											>
												{sibling.name}
											</span>
										</label>
									{/each}
								</div>
							</fieldset>
						{/if}
						<div class="space-y-1.5">
							<label for="act-loggedAt" class="text-sm font-medium text-foreground">
								{t(locale, 'page.journal.day.activityTime')}
							</label>
							<Input
								id="act-loggedAt"
								name="loggedAt"
								type="datetime-local"
								autocomplete="off"
								class="h-9"
								value={defaultLoggedAt()}
							/>
						</div>
						{#if hasDuration}
							<div class="space-y-1.5">
								<label for="act-duration" class="text-sm font-medium text-foreground">
									{t(locale, 'page.journal.day.activityDuration')}
								</label>
								<div class="flex gap-2">
									{#each [15, 30, 45, 60] as mins (mins)}
										<Button
											type="button"
											variant="outline"
											size="sm"
											onclick={() => (duration = String(mins))}
										>
											{mins}m
										</Button>
									{/each}
									<Input
										id="act-duration"
										name="durationMinutes"
										type="number"
										min="1"
										autocomplete="off"
										bind:value={duration}
										class="h-9 flex-1"
										placeholder="30"
									/>
								</div>
							</div>
						{/if}
						<div class="space-y-1.5">
							<label for="act-notes" class="text-sm font-medium text-foreground">
								{t(locale, 'page.journal.day.activityNotes')}
							</label>
							<MarkdownTextarea
								id="act-notes"
								name="notes"
								placeholder={t(locale, 'page.journal.day.activityNotes')}
								rows={3}
							/>
						</div>
						<div class="flex gap-3">
							<button
								type="submit"
								class="inline-flex items-center justify-center rounded-md bg-primary text-primary-foreground px-3 py-1.5 text-sm font-medium shadow hover:bg-primary/90 transition-colors"
							>
								{t(locale, 'page.journal.day.logIt')}
							</button>
							<button
								type="button"
								onclick={() => (showActivityForm = false)}
								class="inline-flex items-center justify-center rounded-md border border-input bg-background px-3 py-1.5 text-sm font-medium shadow-sm hover:bg-accent transition-colors"
							>
								{t(locale, 'common.cancel')}
							</button>
						</div>
					</form>
				</div>
			{/if}

			{#if data.dailyEvents.length === 0 && !showActivityForm}
				<EmptyState tint="gold" title={t(locale, 'page.journal.day.noActivities')}>
					{#snippet icon()}<Activity class="h-5 w-5" />{/snippet}
				</EmptyState>
			{:else if data.dailyEvents.length > 0}
				<div class="divide-y divide-border rounded-lg border border-border overflow-hidden">
					{#each data.dailyEvents as event (event.id)}
						{#if editingActivityId === event.id}
							<div class="px-5 py-4">
								<form
									method="POST"
									action="?/updateActivity"
									use:localDatetimes
									use:enhance={() => {
										const key = dayKey();
										return ({ update }) => {
											update();
											if (key === dayKey()) editingActivityId = null;
										};
									}}
									class="space-y-4"
								>
									<input type="hidden" name="id" value={event.id} />
									<ActivityTypePills
										types={SPECIES_ACTIVITY_TYPES[species]}
										bind:selected={editActivityType}
										current={editActivityOriginalType}
										{species}
										legend={t(locale, 'page.journal.day.activityType')}
										compact
									/>
									<!-- While the saved type is unchanged, saved subtypes outside the
									species list stay offered so they survive the edit. -->
									<SubtypePills
										type={editActivityType}
										bind:selected={editActivitySubtypes}
										{species}
										values={editActivityType === editActivityOriginalType
											? subtypesKeepingSaved(species, editActivityType, event.subtypes ?? [])
											: undefined}
									/>
									<div class="grid grid-cols-2 gap-4">
										<div class="space-y-1.5">
											<label
												for="edit-act-loggedAt-{event.id}"
												class="text-sm font-medium text-foreground"
											>
												{t(locale, 'page.journal.day.activityTime')}
											</label>
											<Input
												id="edit-act-loggedAt-{event.id}"
												name="loggedAt"
												autocomplete="off"
												type="datetime-local"
												class="h-9"
												value={localDatetimeISO(new Date(event.loggedAt))}
											/>
										</div>
										{#if editActivityHasDuration}
											<div class="space-y-1.5">
												<label
													for="edit-act-duration-{event.id}"
													class="text-sm font-medium text-foreground"
												>
													{t(locale, 'page.journal.day.activityDuration')}
												</label>
												<Input
													id="edit-act-duration-{event.id}"
													name="durationMinutes"
													autocomplete="off"
													type="number"
													min="1"
													class="h-9"
													value={event.durationMinutes ?? ''}
													placeholder="30"
												/>
											</div>
										{/if}
									</div>
									<div class="space-y-1.5">
										<label
											for="edit-act-notes-{event.id}"
											class="text-sm font-medium text-foreground"
										>
											{t(locale, 'page.journal.day.activityNotes')}
										</label>
										<MarkdownTextarea
											id="edit-act-notes-{event.id}"
											name="notes"
											value={event.notes ?? ''}
											placeholder={t(locale, 'page.journal.day.activityNotes')}
											rows={3}
										/>
									</div>
									<div class="flex gap-3">
										<button
											type="submit"
											class="inline-flex items-center justify-center rounded-md bg-primary text-primary-foreground px-3 py-1.5 text-sm font-medium shadow hover:bg-primary/90 transition-colors"
										>
											{t(locale, 'common.save')}
										</button>
										<button
											type="button"
											onclick={() => (editingActivityId = null)}
											class="inline-flex items-center justify-center rounded-md border border-input bg-background px-3 py-1.5 text-sm font-medium shadow-sm hover:bg-accent transition-colors"
										>
											{t(locale, 'common.cancel')}
										</button>
									</div>
								</form>
							</div>
						{:else}
							<div class="flex items-center gap-2 pl-5 pr-3 py-3">
								<button
									type="button"
									onclick={() => openActivityDetail(event)}
									class="flex items-center gap-3 flex-1 min-w-0 text-left hover:bg-accent rounded-lg pl-2 pr-2 py-1 transition-colors -ml-2"
								>
									<span
										class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gold/15 text-lg"
									>
										{customActivityDisplayIcon(
											event.type,
											event.subtypes,
											event.customActivity?.name,
											species
										)}
									</span>
									<div class="flex-1 min-w-0">
										<div class="flex items-center gap-2">
											<Badge variant="gold">
												{event.customActivity?.name ??
													activityDisplayLabel(locale, event.type, event.subtypes)}
											</Badge>
											{#if event.durationMinutes}
												<span class="text-xs text-muted-foreground">
													{event.durationMinutes} min
												</span>
											{/if}
										</div>
										{#if event.notes}
											<p class="text-sm mt-0.5 text-muted-foreground">
												{stripMarkdown(event.notes)}
											</p>
										{/if}
									</div>
									<div class="text-xs shrink-0 text-muted-foreground text-right">
										<LocalTime date={event.loggedAt} format="time" />
										<ByLine user={event.logger} />
									</div>
								</button>
								<Button
									variant="soft"
									size="sm"
									class="h-7 px-2 text-xs gap-1.5 shrink-0"
									onclick={() => startEditActivity(event)}
								>
									<Pencil class="h-3.5 w-3.5" /><span class="hidden sm:inline">
										{t(locale, 'common.edit')}
									</span>
								</Button>
								<Button
									variant="softDestructive"
									size="sm"
									class="h-7 px-2 text-xs gap-1.5 shrink-0"
									onclick={() => {
										deleteActivityId = event.id;
										openConfirm(() => deleteActivityForm?.requestSubmit());
									}}
								>
									<Trash2 class="h-3.5 w-3.5" /><span class="hidden sm:inline">
										{t(locale, 'common.delete')}
									</span>
								</Button>
							</div>
						{/if}
					{/each}
				</div>
			{/if}
		</div>

		<DayHealthRecords
			items={data.dayItems}
			onOpenRecord={openRecord}
			onPreviewDocument={(doc) => (previewDoc = doc)}
			headerAction={canEditRecords ? addMenu : undefined}
			panel={canEditRecords && showLinkForm ? linkHealthPanel : undefined}
		/>
		{#if canEditRecords}
			<input
				bind:this={docInput}
				type="file"
				multiple
				accept={DOCUMENT_ACCEPT}
				class="hidden"
				onchange={(e) => uploadDocs(e.currentTarget.files)}
			/>
		{/if}
		{#if uploadingDocs}
			<p class="text-sm text-muted-foreground" aria-live="polite">
				{t(locale, 'page.documents.uploading')}
			</p>
		{/if}
		{#if docFailures.length > 0}
			<div role="alert" class="space-y-1 text-sm">
				<p>{t(locale, 'page.journal.day.uploadFailedTitle')}</p>
				<ul class="list-disc pl-5 text-destructive">
					{#each docFailures as f, i (i)}
						<li>
							{t(locale, 'attachments.itemFailed', { name: f.name, message: f.message })}
						</li>
					{/each}
				</ul>
			</div>
		{/if}
		{#if paperlessError}
			<p role="alert" class="text-sm text-destructive">{paperlessError}</p>
		{/if}
		{#if filedUnder}
			<p class="text-sm text-muted-foreground" aria-live="polite">
				{t(locale, 'page.journal.day.filedUnder', { date: filedUnder })}
				<a class="underline hover:text-foreground" href="/{companion.id}/journal/{filedUnder}">
					{t(locale, 'page.journal.day.openDay')}
				</a>
			</p>
		{/if}

		<!-- Recent entries -->
		{#if data.recentEntries.length > 0}
			<div class="space-y-2 pt-2 border-t border-border">
				<p class="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
					{t(locale, 'page.journal.day.recentEntries')}
				</p>
				<div class="flex flex-wrap gap-2">
					{#each data.recentEntries as e (e.date)}
						{@const entryMood = e.date === data.date ? mood : (e.mood ?? '')}
						<a
							href="/{companion.id}/journal/{e.date}"
							class="flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium border transition-colors {e.date ===
							data.date
								? 'bg-primary/10 border-primary/30 text-primary'
								: 'border-border text-muted-foreground hover:text-foreground'}"
						>
							{#if entryMood === 'great'}🤩{:else if entryMood === 'good'}😊{:else if entryMood === 'meh'}😐{:else if entryMood === 'off'}😕{:else if entryMood === 'sick'}🤒{:else}<NotebookPen
									class="h-3.5 w-3.5"
								/>{/if}
							{e.date}
						</a>
					{/each}
				</div>
			</div>
		{/if}
	</div>
</div>

<form
	bind:this={deleteActivityForm}
	method="POST"
	action="?/deleteActivity"
	use:enhance
	class="hidden"
>
	<input type="hidden" name="id" value={deleteActivityId} />
</form>

<ConfirmDialog
	open={confirmOpen}
	message={t(locale, 'component.confirmDialog.cantBeUndone')}
	onconfirm={() => {
		confirmOpen = false;
		confirmAction?.();
	}}
	oncancel={() => (confirmOpen = false)}
/>

{#if previewDoc}
	<DocumentPreview
		open={true}
		url={documentUrl(companion.id, previewDoc.filename)}
		mimeType={previewDoc.mimeType}
		title={previewDoc.title}
		onclose={() => (previewDoc = null)}
	/>
{/if}

{#if detailRecord}
	<HealthDetailModal
		detail={detailRecord}
		documents={detailRecord.kind === 'health' ? detailRecord.documents : []}
		onclose={() => (detailRecord = null)}
		onPreviewDocument={(doc) => (previewDoc = doc)}
		healthHref={healthRecordHref(companion.id, detailRecord)}
		journalHref={(d) => `/${companion.id}/journal/${d}`}
		currentDate={data.date}
		footerExtra={detailRecord.kind === 'health' && detailRecord.linkedHere && canEditRecords
			? unlinkAction
			: undefined}
	/>
{/if}

{#if showHealthModal && canEditRecords}
	<DayHealthEventModal
		companionId={data.companion.id}
		defaultAt={defaultLoggedAt()}
		documents={data.attachableDocuments}
		uploadMaxMb={data.uploadMaxMb}
		paperlessEnabled={data.paperlessEnabled ?? false}
		flush={() => autosave.flush()}
		onclose={() => (showHealthModal = false)}
	/>
{/if}

{#if showIncidentModal && canEditRecords}
	<IncidentFormModal
		companionId={data.companion.id}
		defaultStart={dayAtNow()}
		uploadMaxMb={data.uploadMaxMb}
		videoMaxMb={data.videoMaxMb}
		flush={() => autosave.flush()}
		onclose={() => (showIncidentModal = false)}
	/>
{/if}

{#if showWeightModal && canEditRecords}
	<DayWeightModal
		defaultAt={defaultLoggedAt()}
		defaultUnit={companion.weightUnit}
		flush={() => autosave.flush()}
		onclose={() => (showWeightModal = false)}
	/>
{/if}

{#if data.paperlessEnabled && canEditRecords}
	<PaperlessPicker
		open={paperlessOpen}
		onpick={pickFromPaperless}
		onclose={() => (paperlessOpen = false)}
	/>
{/if}

<!-- After the add modals so it stacks on top of them. -->
<ConfirmDialog
	open={autosave.leaveTarget !== null}
	message={t(locale, 'page.journal.day.leaveUnsaved')}
	confirmLabel={t(locale, 'page.journal.day.leave')}
	onconfirm={() => autosave.confirmLeave()}
	oncancel={() => autosave.stay()}
/>

{#snippet addMenu()}
	<ActionMenu label={t(locale, 'page.journal.day.add')} items={addItems} />
{/snippet}

{#snippet linkHealthPanel()}
	<DayLinkHealthPanel
		events={data.linkableHealthEvents}
		error={form?.linkError}
		beforeSubmit={() => autosave.flush()}
		onclose={() => (showLinkForm = false)}
	/>
{/snippet}

{#snippet unlinkAction()}
	{#if detailRecord}
		<form
			method="POST"
			action="?/unlinkHealth"
			use:enhance={async () => {
				await autosave.flush();
				return async ({ result, update }) => {
					if (result.type === 'success') detailRecord = null;
					await update({ reset: false });
				};
			}}
		>
			<input type="hidden" name="healthEventId" value={detailRecord.id} />
			<Button type="submit" variant="softDestructive" size="sm">
				<Unlink class="h-3.5 w-3.5 mr-1.5" />{t(locale, 'component.healthDetail.unlink')}
			</Button>
		</form>
		{#if form?.unlinkError}
			<p role="alert" class="w-full text-sm text-destructive">{form.unlinkError}</p>
		{/if}
	{/if}
{/snippet}
