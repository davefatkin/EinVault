<script lang="ts">
	import type { PageData, ActionData } from './$types';
	import QuickLogButtons from '#lib/components/log/QuickLogButtons.svelte';
	import CompanionAvatar from '#lib/components/CompanionAvatar.svelte';
	import CelebrationBanner from '#lib/components/CelebrationBanner.svelte';
	import GettingStartedChecklist from '#lib/components/getting-started/GettingStartedChecklist.svelte';
	import WeightSparkline from '#lib/components/WeightSparkline.svelte';
	import LocalTime from '#lib/components/LocalTime.svelte';
	import MedicationLinkChip from '#lib/components/medications/MedicationLinkChip.svelte';
	import ByLine from '#lib/components/ByLine.svelte';
	import { Card, CardHeader, CardTitle, CardContent } from '#lib/components/ui/card/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Separator } from '#lib/components/ui/separator/index.js';
	import {
		ClipboardList,
		Bell,
		HeartPulse,
		Pencil,
		Printer,
		UserCheck,
		FileText,
		X,
		Activity,
		Pill,
		Package,
		Plus
	} from '@lucide/svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import { enhance } from '$app/forms';
	import { tick } from 'svelte';
	import { renderMarkdown } from '#lib/markdown.js';
	import { stripMarkdown } from '#lib/markdown-strip.js';
	import {
		REMINDER_ICONS,
		activityTypeOptions,
		eventIcon,
		eventLabel,
		healthTypeLabel,
		documentCategoryLabel,
		reminderTypeLabel
	} from '#lib/i18n/labels.js';
	import { reminderAllowsLogEvent } from '#lib/health.js';
	import ReminderCompleteButtons from '#lib/components/reminders/ReminderCompleteButtons.svelte';
	import DoseDoneNote from '#lib/components/medications/DoseDoneNote.svelte';
	import { doseSupplyOf } from '#lib/medications.js';
	import { t, tp, getLocale } from '#lib/i18n/index.js';
	import CompanionMeta from '#lib/components/CompanionMeta.svelte';
	import { createPendingDismissals } from '#lib/pendingDismiss.svelte.js';
	import { registerDismissForm } from '#lib/actions/registerDismissForm.js';
	import { clearSubmittingFlag } from '#lib/clearSubmittingFlag.js';
	import { formatRecurrence } from '#lib/reminderRecurrence.js';
	import { reminderUrgency } from '#lib/reminderBuckets.js';
	import { careStatus } from '#lib/careStatus.js';
	import DocumentPreview from '#lib/components/DocumentPreview.svelte';
	import ActivityDetailModal from '#lib/components/log/ActivityDetailModal.svelte';
	import { convertWeight } from '#lib/weightChart.js';
	import { SPECIES_QUICK_DEFAULTS, toSpecies } from '#lib/species.js';
	import MoodTrendCard from '#lib/components/companion/MoodTrendCard.svelte';
	import ActivityTimeCard from '#lib/components/companion/ActivityTimeCard.svelte';
	import OpenIncidentBanner from '#lib/components/incidents/OpenIncidentBanner.svelte';
	import { incidentPath } from '#lib/incidents.js';
	import MedicationSummaryRow from '#lib/components/medications/MedicationSummaryRow.svelte';
	import SupplySummaryRow from '#lib/components/supplies/SupplySummaryRow.svelte';
	import { ownerMedicationCaps } from '#lib/medications.js';

	let { data, form }: { data: PageData; form: ActionData } = $props();
	let {
		companion,
		recentHealth,
		recentDaily,
		upcomingReminders,
		recentWeights,
		activeCaretakerShift,
		recentDocuments
	} = $derived(data);

	const locale = getLocale();

	// Quick log shortcuts: the species trio, same as the caretaker view offers.
	let species = $derived(toSpecies(companion.species));
	let quickLogTypes = $derived(
		activityTypeOptions(locale, SPECIES_QUICK_DEFAULTS[species], species)
	);

	// Care status derived from outstanding reminders and open incidents
	let status = $derived(
		careStatus(
			upcomingReminders.map((r) => ({ dueAt: r.dueAt, completedAt: r.completedAt ?? null })),
			undefined,
			data.openIncidents.length
		)
	);

	// Quick stats derived from loaded data
	let latestWeight = $derived(recentWeights.length > 0 ? recentWeights[0] : null);
	// Latest weight converted to the companion's display unit, so it matches
	// the unit shown by the sparkline and the health page's chart.
	let latestWeightDisplay = $derived(
		latestWeight
			? Math.round(
					convertWeight(latestWeight.weight, latestWeight.unit, companion.weightUnit) * 10
				) / 10
			: null
	);
	// "Next Vet" surfaces the soonest vet or vaccination reminder only, not just
	// the next reminder of any type (medication, grooming, etc.).
	let nextReminder = $derived(
		upcomingReminders.find((r) => r.type === 'vet' || r.type === 'vaccination') ?? null
	);
	let activityCount = $derived(recentDaily.length);

	// Sparkline plots every entry in the companion's display unit so mixed-unit
	// history does not jump. (The field is named `kg` by WeightSparkline; it
	// carries whatever unit the companion displays in.)
	let sparklinePoints = $derived(
		[...recentWeights].reverse().map((w) => ({
			date: w.recordedAt,
			kg: convertWeight(w.weight, w.unit, companion.weightUnit)
		}))
	);

	// Merged activity timeline: recentDaily + recentHealth, newest first, capped at 8
	type ActivityItem =
		| { kind: 'activity'; ts: Date; item: (typeof recentDaily)[0] }
		| { kind: 'health'; ts: Date; item: (typeof recentHealth)[0] };

	let activityTimeline = $derived(
		(
			[
				...recentDaily.map((e) => ({
					kind: 'activity' as const,
					ts: new Date(e.loggedAt),
					item: e
				})),
				...recentHealth.map((e) => ({
					kind: 'health' as const,
					ts: new Date(e.occurredAt),
					item: e
				}))
			] as ActivityItem[]
		)
			// No client-clock "future" filter here: loggedAt comes from the server
			// clock, and any skew between the two hides freshly logged items (#179).
			// The server already rejects far-future timestamps at write time.
			.sort((a, b) => b.ts.getTime() - a.ts.getTime())
			.slice(0, 8)
	);

	// Reminder urgency ('tomorrow' renders the same as 'upcoming' here: a date chip)
	function urgencyOf(dueAt: Date | string) {
		return reminderUrgency(dueAt, new Date());
	}

	// Detail modal
	type SelectedItem =
		| { kind: 'reminder'; item: (typeof upcomingReminders)[0] }
		| { kind: 'weight'; item: (typeof recentWeights)[0] }
		| { kind: 'activity'; item: (typeof recentDaily)[0] }
		| { kind: 'health'; item: (typeof recentHealth)[0] };

	let selected = $state<SelectedItem | null>(null);
	let dialogEl = $state<HTMLElement | null>(null);

	// Avatar lightbox
	let avatarLightboxOpen = $state(false);
	let avatarUrl = $derived(companion.avatarPath ? `/api/avatars/${companion.id}` : null);

	// Document preview
	type RecentDoc = (typeof recentDocuments)[0];
	let previewDoc = $state<RecentDoc | null>(null);
	function docUrl(doc: RecentDoc) {
		return `/api/documents/${companion.id}/${doc.filename}`;
	}

	function closeAvatarLightbox() {
		avatarLightboxOpen = false;
		(document.activeElement as HTMLElement)?.blur();
	}

	// Pending reminder dismissals
	const undoDelayMs = $derived((data.reminderUndoSeconds ?? 0) * 1000);
	const pendingDismiss = createPendingDismissals(
		() => locale,
		() => undoDelayMs
	);
	const dismissFormRegistry = new Map<string, HTMLFormElement>();
	const skipFormRegistry = new Map<string, HTMLFormElement>();

	$effect(() => () => pendingDismiss.cleanup());

	function handleSkip(reminderId: string, title: string) {
		const form = skipFormRegistry.get(reminderId);
		if (!form) return;
		pendingDismiss.queue(`skip-${reminderId}`, form, title, { kind: 'skip' });
	}

	function submitWithAndEvent(reminderId: string) {
		const form = dismissFormRegistry.get(reminderId);
		if (!form) {
			console.warn('Reminder dismiss form not found for', reminderId);
			return;
		}
		pendingDismiss.commitWithEvent(reminderId, form);
	}

	function handleWindowKey(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			if (avatarLightboxOpen) {
				closeAvatarLightbox();
				return;
			}
			if (previewDoc) {
				previewDoc = null;
				return;
			}
			if (selected) {
				closeDetail();
				return;
			}
		}
	}

	async function openDetail(s: SelectedItem) {
		selected = s;
		await tick();
		dialogEl?.focus();
	}

	function closeDetail() {
		selected = null;
	}

	function eventDate(d: Date | string): string {
		return new Date(d).toISOString().slice(0, 10);
	}

	function trapFocus(e: KeyboardEvent) {
		if (!dialogEl) return;
		const focusable = Array.from(
			dialogEl.querySelectorAll<HTMLElement>(
				'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
			)
		).filter((el) => !el.hasAttribute('disabled'));
		if (!focusable.length) return;
		const first = focusable[0];
		const last = focusable[focusable.length - 1];
		if (e.key === 'Tab') {
			if (e.shiftKey) {
				if (document.activeElement === first) {
					e.preventDefault();
					last.focus();
				}
			} else {
				if (document.activeElement === last) {
					e.preventDefault();
					first.focus();
				}
			}
		}
	}
</script>

<svelte:window onkeydown={handleWindowKey} />

<svelte:head>
	<title>{companion.name} | EinVault</title>
</svelte:head>

<!-- Avatar lightbox -->
{#if avatarLightboxOpen && avatarUrl}
	<div
		role="dialog"
		aria-modal="true"
		aria-label={t(locale, 'aria.viewPhoto', { name: companion.name })}
		class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85"
		onclick={closeAvatarLightbox}
		onkeydown={(e) => e.key === 'Escape' && closeAvatarLightbox()}
		tabindex="-1"
	>
		<div
			role="presentation"
			onclick={(e) => e.stopPropagation()}
			onkeydown={(e) => e.stopPropagation()}
			class="relative max-w-sm w-full"
		>
			<div class="flex justify-end mb-2">
				<button
					type="button"
					onclick={closeAvatarLightbox}
					class="text-white/70 hover:text-white p-1 rounded"
					aria-label={t(locale, 'page.dashboard.closePhoto')}
				>
					<X class="h-5 w-5" />
				</button>
			</div>
			<img
				src={avatarUrl}
				alt={t(locale, 'component.avatar.alt', { name: companion.name })}
				class="w-full rounded-xl object-contain max-h-[80vh] shadow-2xl"
			/>
		</div>
	</div>
{/if}

<!-- Detail modal -->
{#if selected}
	{#if selected.kind === 'activity'}
		<ActivityDetailModal
			event={selected.item}
			onclose={closeDetail}
			journalHref={companion.isActive !== false
				? `/${companion.id}/journal/${eventDate(selected.item.loggedAt)}`
				: null}
			{species}
		/>
	{:else}
		<div class="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-4 sm:p-6">
			<button
				tabindex="-1"
				class="absolute inset-0 bg-black/50 backdrop-blur-sm"
				aria-label={t(locale, 'page.dashboard.closeDialog')}
				onclick={closeDetail}
			></button>
			<div
				bind:this={dialogEl}
				role="dialog"
				aria-modal="true"
				tabindex="-1"
				onkeydown={trapFocus}
				class="relative z-10 w-full max-w-md rounded-xl border bg-card text-card-foreground shadow-xl focus:outline-none
				animate-in fade-in-0 zoom-in-95 slide-in-from-bottom-4 sm:slide-in-from-bottom-0 duration-200"
			>
				<div class="flex items-center justify-between px-5 pt-5 pb-3">
					<h2 class="font-semibold text-base text-foreground">
						{#if selected.kind === 'reminder'}
							{selected.item.title}
						{:else if selected.kind === 'weight'}
							{t(locale, 'page.dashboard.modalWeightEntry')}
						{:else if selected.kind === 'health'}
							{selected.item.title}
						{/if}
					</h2>
					<button
						onclick={closeDetail}
						aria-label={t(locale, 'common.close')}
						class="rounded-md p-1 text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
					>
						<X class="h-4 w-4" />
					</button>
				</div>

				<Separator />

				<div class="px-5 py-4 space-y-3 text-sm">
					{#if selected.kind === 'reminder'}
						{@const r = selected.item}
						<div class="flex items-center gap-3">
							<span class="w-20 shrink-0 text-xs font-medium text-muted-foreground">
								{t(locale, 'page.dashboard.modalLabelType')}
							</span>
							<Badge variant="coral" class="capitalize">{reminderTypeLabel(locale, r.type)}</Badge>
						</div>
						<div class="flex items-center gap-3">
							<span class="w-20 shrink-0 text-xs font-medium text-muted-foreground">
								{t(locale, 'page.dashboard.modalLabelDue')}
							</span>
							<span class="text-foreground"><LocalTime date={r.dueAt} format="datetime" /></span>
						</div>
						{#if r.medication}
							<div class="flex items-center gap-3">
								<span class="w-20 shrink-0 text-xs font-medium text-muted-foreground">
									{t(locale, 'page.reminders.detailMedication')}
								</span>
								<MedicationLinkChip
									name={r.medication.name}
									href="/{companion.id}/medications/{r.medication.id}"
								/>
							</div>
							<DoseDoneNote supply={doseSupplyOf(r.medication)} />
						{/if}
						{#if r.isRecurring}
							<div class="flex items-center gap-3">
								<span class="w-20 shrink-0 text-xs font-medium text-muted-foreground">
									{t(locale, 'page.dashboard.modalLabelRepeats')}
								</span>
								<span class="text-foreground">{formatRecurrence(r, locale, 'full')}</span>
							</div>
						{/if}
						{#if r.description}
							<div class="pt-1">
								<p class="text-xs font-medium text-muted-foreground mb-1">
									{t(locale, 'page.dashboard.modalLabelNotes')}
								</p>
								<div class="prose prose-sm dark:prose-invert max-w-none">
									{@html renderMarkdown(r.description)}
								</div>
							</div>
						{/if}
						<ByLine user={r.logger} />
					{:else if selected.kind === 'weight'}
						{@const w = selected.item}
						<div class="flex items-center gap-3">
							<span class="w-20 shrink-0 text-xs font-medium text-muted-foreground">
								{t(locale, 'page.dashboard.modalLabelWeight')}
							</span>
							<span class="text-xl font-bold text-foreground">
								{w.weight}
								<span class="text-sm font-normal text-muted-foreground">{w.unit}</span>
							</span>
						</div>
						<div class="flex items-center gap-3">
							<span class="w-20 shrink-0 text-xs font-medium text-muted-foreground">
								{t(locale, 'page.dashboard.modalLabelRecorded')}
							</span>
							<span class="text-foreground">
								<LocalTime date={w.recordedAt} format="datetime" /><ByLine
									user={w.logger}
									variant="inline"
								/>
							</span>
						</div>
						{#if w.notes}
							<div class="pt-1">
								<p class="text-xs font-medium text-muted-foreground mb-1">
									{t(locale, 'page.dashboard.modalLabelNotes')}
								</p>
								<div class="prose prose-sm dark:prose-invert max-w-none">
									{@html renderMarkdown(w.notes)}
								</div>
							</div>
						{/if}
					{:else if selected.kind === 'health'}
						{@const h = selected.item}
						<div class="flex items-center gap-3">
							<span class="w-20 shrink-0 text-xs font-medium text-muted-foreground">
								{t(locale, 'page.dashboard.modalLabelType')}
							</span>
							<Badge variant="teal" class="capitalize">{healthTypeLabel(locale, h.type)}</Badge>
						</div>
						<div class="flex items-center gap-3">
							<span class="w-20 shrink-0 text-xs font-medium text-muted-foreground">
								{t(locale, 'page.dashboard.modalLabelDate')}
							</span>
							<span class="text-foreground">
								<LocalTime date={h.occurredAt} format="datetime" /><ByLine
									user={h.logger}
									variant="inline"
								/>
							</span>
						</div>
						{#if h.vetName || h.vetClinic}
							<div class="flex items-center gap-3">
								<span class="w-20 shrink-0 text-xs font-medium text-muted-foreground">
									{t(locale, 'page.dashboard.modalLabelVet')}
								</span>
								<span class="text-foreground">
									{[h.vetName, h.vetClinic].filter(Boolean).join(', ')}
								</span>
							</div>
						{/if}
						{#if h.notes}
							<div class="pt-1">
								<p class="text-xs font-medium text-muted-foreground mb-1">
									{t(locale, 'page.dashboard.modalLabelNotes')}
								</p>
								<div class="prose prose-sm dark:prose-invert max-w-none">
									{@html renderMarkdown(h.notes)}
								</div>
							</div>
						{/if}
					{/if}
				</div>

				<Separator />

				{#if companion.isActive !== false}
					<div class="flex gap-2 px-5 py-4">
						{#if selected.kind === 'reminder'}
							{@const allowLogEvent = reminderAllowsLogEvent(selected.item)}
							<Button
								href="/{companion.id}/reminders?edit={selected.item.id}"
								variant="soft"
								size="icon-sm"
								aria-label={t(locale, 'page.dashboard.modalEditReminders')}
								title={t(locale, 'page.dashboard.modalEditReminders')}
								onclick={closeDetail}
							>
								<Pencil class="h-4 w-4" />
							</Button>
							<ReminderCompleteButtons
								doseOf={selected.item.medication?.name}
								{allowLogEvent}
								isRecurring={selected.item.isRecurring}
								onDone={() => {
									if (selected?.kind !== 'reminder') return;
									const item = selected.item;
									const form = dismissFormRegistry.get(item.id);
									if (!form) return;
									closeDetail();
									pendingDismiss.queue(item.id, form, item.title, { allowLogEvent });
								}}
								onDoneAndLog={() => {
									if (selected?.kind !== 'reminder') return;
									const item = selected.item;
									closeDetail();
									submitWithAndEvent(item.id);
								}}
								onSkip={() => {
									if (selected?.kind !== 'reminder') return;
									const item = selected.item;
									closeDetail();
									handleSkip(item.id, item.title);
								}}
							/>
						{:else if selected.kind === 'weight' || (selected.kind === 'health' && selected.item.type !== 'incident')}
							<Button
								href="/{companion.id}/health?edit={selected.item.id}"
								variant="soft"
								size="sm"
								onclick={closeDetail}
							>
								<Pencil class="h-3.5 w-3.5 mr-1.5" />
								{t(locale, 'page.dashboard.modalEditHealth')}
							</Button>
						{/if}
					</div>
				{/if}
			</div>
		</div>
	{/if}
{/if}

<div class="space-y-4 pb-20 md:pb-0">
	{#if !companion.isActive}
		<div class="rounded-lg bg-muted/50 px-4 py-2.5 text-sm text-muted-foreground">
			{t(locale, 'page.dashboard.archivedBanner', { name: companion.name })}
		</div>
	{/if}

	{#if data.gettingStarted}
		<!-- An archived pet's pages are read-only, so its card offers the active pets instead. -->
		<GettingStartedChecklist
			view={data.gettingStarted}
			pets={data.companions}
			companionId={companion.isActive ? companion.id : undefined}
			today={data.today}
			isAdmin={data.user.role === 'admin'}
		/>
	{/if}

	<CelebrationBanner entries={data.celebrations} today={data.today} linked={false} />

	<!-- Hero card: gradient wash, avatar, name, quick stats -->
	<Card class="overflow-hidden">
		<div
			class="relative px-5 py-6"
			style="background: radial-gradient(120% 140% at 100% 0%, color-mix(in srgb, var(--color-teal) 25%, transparent), transparent 55%), radial-gradient(120% 140% at 0% 120%, color-mix(in srgb, var(--color-coral) 20%, transparent), transparent 55%), var(--color-card);"
		>
			<!-- Caretaker on shift indicator -->
			{#if activeCaretakerShift}
				<div class="flex items-center gap-1.5 mb-4 text-xs font-medium text-teal">
					<UserCheck class="h-3.5 w-3.5 shrink-0" />
					<span>
						{t(locale, 'page.dashboard.caretakerOnShift')} — {activeCaretakerShift.displayName},
						{t(locale, 'page.dashboard.shiftEnds')}
						<LocalTime date={activeCaretakerShift.endAt} />
					</span>
				</div>
			{/if}

			<!-- Avatar + name row -->
			<div class="flex items-start gap-4">
				<CompanionAvatar
					companionId={companion.id}
					avatarPath={companion.avatarPath}
					name={companion.name}
					size="lg"
					onlightbox={avatarUrl ? () => (avatarLightboxOpen = true) : undefined}
				/>
				<div class="flex-1 min-w-0">
					<div class="flex items-start justify-between gap-2">
						<h1 class="font-display text-2xl font-bold text-foreground leading-tight">
							{companion.name}
						</h1>
						<div class="flex shrink-0 items-center gap-2">
							<!-- Outside the isActive check: archived companions print too. -->
							<Button href="/{companion.id}/sheet" variant="soft" size="sm">
								<Printer class="h-3.5 w-3.5 sm:mr-1.5" />
								<span class="sr-only sm:not-sr-only">
									{t(locale, 'page.sheet.openFromOverview')}
								</span>
							</Button>
							{#if companion.isActive !== false}
								<Button href="/companions/{companion.id}/edit" variant="soft" size="sm">
									<Pencil class="h-3.5 w-3.5 mr-1.5" />
									{t(locale, 'common.edit')}
								</Button>
							{/if}
						</div>
					</div>
					<CompanionMeta {companion} today={data.today} />
					<div class="mt-2">
						{#if status === 'up-to-date'}
							<Badge variant="teal" class="text-xs">
								<HeartPulse class="h-3 w-3 mr-1" />
								{t(locale, 'overview.careStatus.upToDate')}
							</Badge>
						{:else if status === 'due-today'}
							<Badge variant="gold" class="text-xs">
								<HeartPulse class="h-3 w-3 mr-1" />
								{t(locale, 'overview.careStatus.dueToday')}
							</Badge>
						{:else}
							<Badge variant="coral" class="text-xs">
								<HeartPulse class="h-3 w-3 mr-1" />
								{t(locale, 'overview.careStatus.needsAttention')}
							</Badge>
						{/if}
					</div>
				</div>
			</div>

			<!-- Quick stats row: 2-col grid on mobile (weight spans the top row so the
			     sparkline has room), single flex row on sm+ -->
			<div class="mt-5 grid grid-cols-2 gap-x-4 gap-y-3 sm:flex sm:flex-wrap sm:gap-4">
				<!-- Latest weight + trend -->
				<div class="col-span-2 flex flex-col gap-0.5 sm:col-span-1">
					<span class="text-xs text-muted-foreground font-medium uppercase tracking-wide">
						{t(locale, 'page.dashboard.cardWeight')}
					</span>
					{#if latestWeight}
						<button
							type="button"
							onclick={() => latestWeight && openDetail({ kind: 'weight', item: latestWeight })}
							class="flex items-end gap-3 text-left rounded-md px-1 py-0.5 -mx-1 hover:bg-accent transition-colors"
						>
							<span class="text-base font-bold text-foreground">
								{latestWeightDisplay}
								<span class="text-xs font-normal text-muted-foreground">
									{companion.weightUnit}
								</span>
							</span>
							{#if sparklinePoints.length >= 2}
								<span class="text-teal shrink-0">
									<WeightSparkline points={sparklinePoints} width={88} height={28} />
								</span>
							{/if}
						</button>
					{:else}
						<span class="text-sm text-muted-foreground italic">—</span>
					{/if}
				</div>

				<!-- Next reminder -->
				<div class="flex flex-col gap-0.5 min-w-0 sm:flex-1">
					<span class="text-xs text-muted-foreground font-medium uppercase tracking-wide">
						{t(locale, 'page.dashboard.nextVet')}
					</span>
					{#if nextReminder}
						<button
							type="button"
							onclick={() => nextReminder && openDetail({ kind: 'reminder', item: nextReminder })}
							class="text-base font-bold text-foreground truncate text-left rounded-md px-1 py-0.5 -mx-1 hover:bg-accent transition-colors"
						>
							{nextReminder.title}
						</button>
					{:else}
						<span class="text-base font-bold text-muted-foreground italic">—</span>
					{/if}
				</div>

				<!-- Activity count -->
				<div class="flex flex-col gap-0.5 min-w-0">
					<span class="text-xs text-muted-foreground font-medium uppercase tracking-wide">
						{t(locale, 'page.dashboard.cardActivity')}
					</span>
					<span class="text-base font-bold text-foreground">
						{tp(locale, 'page.dashboard.heroRecentActivity', activityCount)}
					</span>
				</div>
			</div>
		</div>
	</Card>

	<OpenIncidentBanner
		incidents={data.openIncidents}
		hrefFor={(id) => incidentPath(companion.id, id)}
	/>

	<MoodTrendCard
		companionId={companion.id}
		archived={companion.isActive === false}
		history={data.moodHistory}
		today={data.moodToday}
		initialDays={data.moodTrendDays}
	/>

	{#if data.activityTime}
		<ActivityTimeCard
			companionId={companion.id}
			archived={companion.isActive === false}
			data={data.activityTime}
			initialWeeks={data.activityTimeWeeks}
			initialHidden={data.activityTimeHidden}
			{species}
		/>
	{/if}

	<!-- With none added yet: a quiet card with one line and an add button in the header. -->
	{#snippet addFirstCard(card: {
		testId: string;
		icon: typeof Pill;
		title: string;
		line: string;
		href: string;
		label: string;
	})}
		<Card data-testid={card.testId}>
			<CardHeader class="pb-2">
				<div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
					<CardTitle class="text-sm font-semibold flex items-center gap-2">
						<card.icon class="h-4 w-4" />
						{card.title}
					</CardTitle>
					<Button href={card.href} variant="ghost" size="sm" class="h-7 text-xs text-primary px-2">
						<Plus class="h-3.5 w-3.5 mr-1" />{card.label}
					</Button>
				</div>
			</CardHeader>
			<CardContent class="pt-0">
				<p class="text-sm text-muted-foreground">{card.line}</p>
			</CardContent>
		</Card>
	{/snippet}

	<!-- Medications card: while something is active, or a prompt when there are none -->
	{#if data.medications.length > 0}
		<Card data-testid="dashboard-medications">
			<CardHeader class="pb-3">
				<div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
					<CardTitle class="text-sm font-semibold flex items-center gap-2">
						<Pill class="h-4 w-4" />
						{t(locale, 'page.medications.title')}
					</CardTitle>
					<Button
						href="/{companion.id}/medications"
						variant="ghost"
						size="sm"
						class="h-7 text-xs text-primary px-2"
					>
						{t(locale, 'page.dashboard.medicationsViewAll')}
					</Button>
				</div>
			</CardHeader>
			<CardContent class="px-0 pt-0 pb-2">
				<ul class="divide-y divide-border">
					{#each data.medications as medication (medication.id)}
						<li>
							<MedicationSummaryRow
								{medication}
								caps={ownerMedicationCaps(companion.isActive !== false)}
								givenAction="?/given"
								detailHref="/{companion.id}/medications/{medication.id}"
							/>
						</li>
					{/each}
				</ul>
			</CardContent>
		</Card>
	{:else if data.noMedications && companion.isActive !== false}
		{@render addFirstCard({
			testId: 'dashboard-medications-empty',
			icon: Pill,
			title: t(locale, 'page.medications.title'),
			line: t(locale, 'page.dashboard.medicationsEmpty'),
			href: `/${companion.id}/medications?new=1`,
			label: t(locale, 'page.medications.add')
		})}
	{/if}

	<!-- Supplies card: while something needs attention, or a prompt when there are none -->
	{#if data.supplies.length > 0}
		<Card data-testid="dashboard-supplies">
			<CardHeader class="pb-3">
				<div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
					<CardTitle class="text-sm font-semibold flex items-center gap-2">
						<Package class="h-4 w-4" />
						{t(locale, 'page.supplies.title')}
					</CardTitle>
					<Button
						href="/{companion.id}/supplies"
						variant="ghost"
						size="sm"
						class="h-7 text-xs text-primary px-2"
					>
						{t(locale, 'page.dashboard.suppliesViewAll')}
					</Button>
				</div>
			</CardHeader>
			<CardContent class="px-0 pt-0 pb-2">
				<ul class="divide-y divide-border">
					{#each data.supplies as supply (supply.id)}
						<li><SupplySummaryRow {supply} companionId={companion.id} /></li>
					{/each}
				</ul>
			</CardContent>
		</Card>
	{:else if data.noSupplies && companion.isActive !== false}
		{@render addFirstCard({
			testId: 'dashboard-supplies-empty',
			icon: Package,
			title: t(locale, 'page.supplies.title'),
			line: t(locale, 'page.dashboard.suppliesEmpty'),
			href: `/${companion.id}/supplies/new`,
			label: t(locale, 'page.supplies.add')
		})}
	{/if}

	<!-- Upcoming reminders card -->
	<Card>
		<CardHeader class="pb-3">
			<div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
				<CardTitle class="text-sm font-semibold flex items-center gap-2">
					<Bell class="h-4 w-4" />
					{t(locale, 'page.dashboard.cardUpcomingReminders')}
				</CardTitle>
				<Button
					href="/{companion.id}/reminders"
					variant="ghost"
					size="sm"
					class="h-7 text-xs text-primary px-2"
				>
					{t(locale, 'page.dashboard.remindersViewAll')}
				</Button>
			</div>
		</CardHeader>
		<CardContent class="pt-0">
			{#if upcomingReminders.length === 0}
				<EmptyState tint="coral" title={t(locale, 'page.dashboard.noUpcomingReminders')}>
					{#snippet icon()}<Bell class="h-5 w-5" />{/snippet}
				</EmptyState>
			{:else}
				<div class="space-y-1">
					{#each upcomingReminders.slice(0, 5) as reminder (reminder.id)}
						{@const urgency = urgencyOf(reminder.dueAt)}
						{@const allowLogEvent = reminderAllowsLogEvent(reminder)}
						<div class="flex items-center gap-1 -mx-2 rounded-md transition-colors">
							<button
								type="button"
								onclick={() => openDetail({ kind: 'reminder', item: reminder })}
								class="flex-1 flex items-center gap-3 text-sm rounded-md px-2 py-2
										hover:bg-accent transition-colors text-left min-w-0"
							>
								<!-- type icon: reminders are coral; urgency lives in the due badge -->
								<span
									class="w-7 h-7 shrink-0 rounded-lg flex items-center justify-center text-sm bg-coral/15 text-coral"
								>
									{REMINDER_ICONS[reminder.type] ?? '📌'}
								</span>
								<div class="flex-1 min-w-0">
									<p class="truncate text-foreground font-medium text-xs">
										{reminder.title}
									</p>
									{#if reminder.isRecurring}
										<p class="text-xs text-muted-foreground truncate">
											{formatRecurrence(reminder, locale, 'short')}
										</p>
									{/if}
									{#if reminder.medication}
										<DoseDoneNote supply={doseSupplyOf(reminder.medication)} />
									{/if}
								</div>
								<!-- due chip -->
								<Badge
									variant={urgency === 'overdue'
										? 'coral'
										: urgency === 'today'
											? 'gold'
											: 'secondary'}
									class="shrink-0 text-xs"
								>
									{#if urgency === 'overdue'}
										{t(locale, 'page.dashboard.reminderOverdue')}
									{:else if urgency === 'today'}
										{t(locale, 'page.dashboard.reminderToday')}
									{:else}
										<LocalTime date={reminder.dueAt} />
									{/if}
								</Badge>
							</button>
							<ReminderCompleteButtons
								doseOf={reminder.medication?.name}
								onDone={() => {
									const form = dismissFormRegistry.get(reminder.id);
									if (form)
										pendingDismiss.queue(reminder.id, form, reminder.title, { allowLogEvent });
								}}
								onDoneAndLog={() => submitWithAndEvent(reminder.id)}
								onSkip={() => handleSkip(reminder.id, reminder.title)}
								isRecurring={reminder.isRecurring}
								{allowLogEvent}
							/>
						</div>
					{/each}
				</div>
				<!-- Hidden dismiss forms -->
				{#each upcomingReminders.slice(0, 5) as reminder (reminder.id + '-form')}
					<form
						method="POST"
						action="?/complete"
						use:enhance={clearSubmittingFlag}
						use:registerDismissForm={{ id: reminder.id, registry: dismissFormRegistry }}
						class="hidden"
					>
						<input type="hidden" name="id" value={reminder.id} />
					</form>
				{/each}
				<!-- Hidden skip forms (recurring only) -->
				{#each upcomingReminders
					.slice(0, 5)
					.filter((r) => r.isRecurring) as reminder (reminder.id + '-skip-form')}
					<form
						method="POST"
						action="?/skip"
						use:enhance={clearSubmittingFlag}
						use:registerDismissForm={{ id: reminder.id, registry: skipFormRegistry }}
						class="hidden"
					>
						<input type="hidden" name="id" value={reminder.id} />
					</form>
				{/each}
			{/if}
		</CardContent>
	</Card>

	<!-- Quick log shortcuts -->
	{#if companion.isActive !== false}
		<section>
			<h2 class="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground mb-3">
				{t(locale, 'page.companion.sectionQuickLog')}
			</h2>
			<div class="mb-2">
				<QuickLogButtons
					buttons={data.quickLogButtons}
					companions={data.companions ?? []}
					primaryCompanionId={companion.id}
					form={form && ('quickLogExecuted' in form || 'quickLogError' in form) ? form : null}
					{species}
					showEmptyHint
				/>
			</div>
			<div class="flex flex-wrap gap-2">
				{#each quickLogTypes as opt (opt.value)}
					<a
						href="/{companion.id}/log?type={opt.value}"
						class="flex-1 flex flex-col items-center gap-1 rounded-xl border border-border bg-card p-3 text-center text-xs font-medium text-muted-foreground hover:bg-accent hover:text-accent-foreground transition-colors"
					>
						<span class="text-lg">{opt.icon}</span>
						<span>{opt.label}</span>
					</a>
				{/each}
				<a
					href="/{companion.id}/log"
					class="flex-1 flex flex-col items-center gap-1 rounded-xl border border-primary/30 bg-primary/5 p-3 text-center text-xs font-medium text-primary hover:bg-primary/10 transition-colors"
				>
					<span class="text-lg">+</span>
					<span>{t(locale, 'page.companion.logActivity')}</span>
				</a>
			</div>
		</section>
	{/if}

	<!-- Recent activity timeline (full width) -->
	<Card>
		<CardHeader class="pb-3">
			<div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
				<CardTitle class="text-sm font-semibold flex items-center gap-2">
					<ClipboardList class="h-4 w-4" />
					{t(locale, 'page.dashboard.cardRecentActivity')}
				</CardTitle>
				{#if companion.isActive !== false}
					<Button
						href="/{companion.id}/journal/{data.today}"
						variant="ghost"
						size="sm"
						class="h-7 text-xs text-primary px-2"
					>
						{t(locale, 'page.dashboard.activityLog')}
					</Button>
				{/if}
			</div>
		</CardHeader>
		<CardContent class="pt-0">
			{#if activityTimeline.length === 0}
				<EmptyState tint="gold" title={t(locale, 'page.dashboard.activityEmpty')}>
					{#snippet icon()}<Activity class="h-5 w-5" />{/snippet}
				</EmptyState>
			{:else}
				<div class="space-y-0.5">
					{#each activityTimeline as entry (entry.item.id)}
						{#if entry.kind === 'activity'}
							{@const event = entry.item}
							<button
								type="button"
								onclick={() => openDetail({ kind: 'activity', item: event })}
								class="w-full rounded-md px-2 py-2 -mx-2 hover:bg-accent transition-colors text-left"
							>
								<div class="flex items-center gap-3 text-sm">
									<span
										class="w-7 h-7 shrink-0 rounded-lg bg-gold/15 flex items-center justify-center text-base"
									>
										{eventIcon(event, species)}
									</span>
									<div class="flex-1 min-w-0">
										<div class="flex items-center gap-2">
											<Badge variant="gold" class="text-xs">
												{eventLabel(locale, event)}
											</Badge>
											{#if event.notes}
												<span class="truncate text-xs text-muted-foreground">
													{stripMarkdown(event.notes)}
												</span>
											{/if}
										</div>
										<div class="flex items-center gap-1 mt-0.5">
											<span class="text-xs text-muted-foreground">
												<LocalTime date={event.loggedAt} format="relative" />
											</span>
											{#if event.logger}
												<ByLine user={event.logger} variant="inline" />
											{/if}
										</div>
									</div>
								</div>
							</button>
						{:else if entry.kind === 'health'}
							{@const event = entry.item}
							{#snippet healthRow()}
								<div class="flex items-center gap-3 text-sm">
									<span
										class="w-7 h-7 shrink-0 rounded-lg bg-teal/10 flex items-center justify-center text-base"
									>
										<HeartPulse class="h-3.5 w-3.5 text-teal" />
									</span>
									<div class="flex-1 min-w-0">
										<div class="flex items-center gap-2">
											<Badge variant="teal" class="capitalize text-xs">
												{healthTypeLabel(locale, event.type)}
											</Badge>
											<span class="truncate text-xs text-foreground">{event.title}</span>
										</div>
										<div class="flex items-center gap-1 mt-0.5">
											<span class="text-xs text-muted-foreground">
												<LocalTime date={event.occurredAt} format="relative" />
											</span>
											{#if event.logger}
												<ByLine user={event.logger} variant="inline" />
											{/if}
										</div>
									</div>
								</div>
							{/snippet}
							{#if event.type === 'incident'}
								<!-- Incidents have their own page; the modal's Edit can't open them. -->
								<a
									href={incidentPath(companion.id, event.id)}
									class="block w-full rounded-md px-2 py-2 -mx-2 hover:bg-accent transition-colors text-left"
								>
									{@render healthRow()}
								</a>
							{:else}
								<button
									type="button"
									onclick={() => openDetail({ kind: 'health', item: event })}
									class="w-full rounded-md px-2 py-2 -mx-2 hover:bg-accent transition-colors text-left"
								>
									{@render healthRow()}
								</button>
							{/if}
						{/if}
					{/each}
				</div>
			{/if}
		</CardContent>
	</Card>

	<!-- Recent documents (if any) -->
	{#if recentDocuments.length > 0}
		<Card>
			<CardHeader class="pb-3">
				<div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
					<CardTitle class="text-sm font-semibold flex items-center gap-2">
						<FileText class="h-4 w-4" />
						{t(locale, 'page.documents.title')}
					</CardTitle>
					<Button
						href="/{companion.id}/documents"
						variant="ghost"
						size="sm"
						class="h-7 text-xs text-primary px-2"
					>
						{t(locale, 'page.dashboard.healthViewAll')}
					</Button>
				</div>
			</CardHeader>
			<CardContent class="pt-0">
				<div class="space-y-1">
					{#each recentDocuments as doc (doc.id)}
						<button
							type="button"
							onclick={() => (previewDoc = doc)}
							class="block w-full rounded-md px-2 py-1.5 -mx-2 hover:bg-accent transition-colors text-left"
						>
							<div class="flex items-center justify-between gap-3 text-sm">
								<span class="truncate text-foreground text-sm">{doc.title}</span>
								<Badge variant="secondary" class="capitalize shrink-0">
									{documentCategoryLabel(locale, doc.category)}
								</Badge>
							</div>
						</button>
					{/each}
				</div>
			</CardContent>
		</Card>
	{/if}
</div>

{#if previewDoc}
	<DocumentPreview
		open={true}
		url={docUrl(previewDoc)}
		mimeType={previewDoc.mimeType}
		title={previewDoc.title}
		onclose={() => (previewDoc = null)}
	/>
{/if}
