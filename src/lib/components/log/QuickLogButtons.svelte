<script lang="ts">
	import { enhance } from '$app/forms';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Check } from '@lucide/svelte';
	import { t, getLocale } from '#lib/i18n/index.js';
	import { activityDisplayIcon } from '#lib/i18n/labels.js';
	import type { Species } from '#lib/activityTypes.js';
	import type { QuickLogItemView, QuickLogRun } from '#lib/quickLogItems.js';
	import { toastQuickLogRun } from '#lib/runToasts.js';

	interface QuickLogButton {
		id: string;
		name: string;
		type: string;
		subtypes: string[] | null;
		durationMinutes: number | null;
		items: QuickLogItemView[];
		rememberAlso: boolean;
		companionIds: string[];
		prefillCompanionIds: string[];
	}
	interface CompanionOption {
		id: string;
		name: string;
	}

	let {
		buttons,
		companions,
		primaryCompanionId = null,
		action = '?/executeQuickLog',
		undoAction = '?/undoQuickLog',
		form,
		species,
		showEmptyHint = false
	}: {
		buttons: QuickLogButton[];
		companions: CompanionOption[];
		primaryCompanionId?: string | null;
		action?: string;
		undoAction?: string;
		form: { quickLogError?: string } | null;
		species?: Species;
		/** Owners only: with no buttons, point at where to make them. */
		showEmptyHint?: boolean;
	} = $props();

	const locale = getLocale();
	let companionName = $derived(new Map(companions.map((c) => [c.id, c.name])));

	const hintParts = $derived(t(locale, 'quickLog.emptyHint', { link: '\u0000' }).split('\u0000'));

	let openId = $state<string | null>(null);
	let selectedIds = $state<string[]>([]);
	let remember = $state(true);
	let submittingId = $state<string | null>(null);

	// The run is saved: say what it did, with Undo (the toast outlives this card).
	function announce(button: QuickLogButton, data: Record<string, unknown> | undefined) {
		const run = data?.quickLogRun as QuickLogRun | undefined;
		if (run) toastQuickLogRun({ locale, name: button.name, items: button.items, run, undoAction });
	}

	function toggle(button: QuickLogButton) {
		if (openId === button.id) {
			openId = null;
			return;
		}
		openId = button.id;
		selectedIds = [...button.prefillCompanionIds];
		remember = button.rememberAlso;
	}
</script>

{#if buttons.length > 0}
	<div class="space-y-2">
		<div class="flex flex-wrap gap-2">
			{#each buttons as button (button.id)}
				{#if button.companionIds.length === 1}
					<!-- Single target → nothing to pick; log directly on click (#175). -->
					<form
						method="POST"
						{action}
						class="contents"
						use:enhance={() => {
							submittingId = button.id;
							return async ({ result, update }) => {
								submittingId = null;
								await update({ reset: false });
								if (result.type === 'success') {
									openId = null;
									announce(button, result.data);
								}
							};
						}}
					>
						<input type="hidden" name="quickLogId" value={button.id} />
						<input type="hidden" name="companionIds" value={button.companionIds[0]} />
						<button
							type="submit"
							disabled={submittingId === button.id}
							title={t(locale, 'quickLog.execute.logNow', { name: button.name })}
							class="inline-flex items-center gap-1.5 rounded-xl border border-border bg-card px-3 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent hover:text-accent-foreground disabled:opacity-60"
						>
							<span>{activityDisplayIcon(button.type, button.subtypes, species)}</span>
							<span>{button.name}</span>
						</button>
					</form>
				{:else}
					<button
						type="button"
						onclick={() => toggle(button)}
						class="inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-sm font-medium transition-colors
						{openId === button.id
							? 'bg-primary/10 border-primary/30 text-primary'
							: 'border-border bg-card text-foreground hover:bg-accent hover:text-accent-foreground'}"
					>
						<span>{activityDisplayIcon(button.type, button.subtypes, species)}</span>
						<span>{button.name}</span>
					</button>
				{/if}
			{/each}
		</div>

		{#each buttons as button (button.id)}
			{#if openId === button.id}
				<form
					method="POST"
					{action}
					use:enhance={() => {
						submittingId = button.id;
						return async ({ result, update }) => {
							submittingId = null;
							await update({ reset: false });
							if (result.type === 'success') {
								openId = null;
								announce(button, result.data);
							}
						};
					}}
					class="rounded-xl border bg-card p-3 space-y-3 animate-slide-up"
				>
					<input type="hidden" name="quickLogId" value={button.id} />

					<fieldset class="space-y-1.5">
						<legend class="text-xs font-medium text-muted-foreground">
							{t(locale, 'quickLog.execute.targets')}
						</legend>
						<div class="flex flex-wrap gap-2">
							{#each button.companionIds as cid (cid)}
								{@const checked = selectedIds.includes(cid)}
								{@const locked = cid === primaryCompanionId}
								<label class={locked ? 'cursor-default' : 'cursor-pointer'}>
									<input
										type="checkbox"
										name="companionIds"
										value={cid}
										bind:group={selectedIds}
										disabled={locked}
										class="sr-only peer"
									/>
									{#if locked}
										<!-- disabled inputs are excluded from submission; carry the value -->
										<input type="hidden" name="companionIds" value={cid} />
									{/if}
									<span
										class="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors
										peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2
										{checked || locked
											? 'bg-primary/10 border-primary ring-1 ring-inset ring-primary/40 text-primary'
											: 'border-border text-muted-foreground hover:text-foreground'}"
									>
										{#if checked || locked}
											<Check class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
										{/if}
										{companionName.get(cid) ?? cid}
										{#if locked}
											<span class="sr-only">{t(locale, 'quickLog.execute.alwaysIncluded')}</span>
										{/if}
									</span>
								</label>
							{/each}
						</div>
					</fieldset>

					<label class="flex items-center gap-2 text-xs text-muted-foreground">
						<input
							type="checkbox"
							name="remember"
							bind:checked={remember}
							class="h-4 w-4 accent-primary"
						/>
						{t(locale, 'quickLog.execute.remember')}
					</label>

					<Button
						type="submit"
						size="sm"
						disabled={(selectedIds.length === 0 && !primaryCompanionId) ||
							submittingId === button.id}
					>
						{t(locale, 'quickLog.execute.logNow', { name: button.name })}
					</Button>
				</form>
			{/if}
		{/each}

		<!-- Errors sit below the actions so a result never shifts the buttons (#245). -->
		{#if form?.quickLogError}
			<div
				role="alert"
				class="rounded-lg border border-coral/30 bg-coral/10 px-3 py-2 text-sm text-coral"
			>
				{form.quickLogError}
			</div>
		{/if}
	</div>
{/if}
{#if buttons.length === 0 && showEmptyHint}
	<p class="text-xs text-muted-foreground" data-testid="quick-log-empty-hint">
		{hintParts[0]}<a
			href="/settings/quick-logs"
			class="font-medium text-primary-link underline-offset-2 hover:underline"
		>
			{t(locale, 'gettingStarted.quickLogSettings')}
		</a>{hintParts[1]}
	</p>
{/if}
