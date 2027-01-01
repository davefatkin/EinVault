<script lang="ts">
	import type { ActionData } from './$types';
	import { enhance } from '$app/forms';
	import MarkdownTextarea from '#lib/components/MarkdownTextarea.svelte';
	import SpeciesPicker from '#lib/components/companion/SpeciesPicker.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Select } from '#lib/components/ui/select/index.js';
	import { Separator } from '#lib/components/ui/separator/index.js';
	import { Alert, AlertDescription } from '#lib/components/ui/alert/index.js';
	import { ChevronLeft, PawPrint } from '@lucide/svelte';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import { page } from '$app/state';
	import { t, getLocale } from '#lib/i18n/index.js';
	import { speciesLabels } from '#lib/i18n/labels.js';
	import { defaultWeightUnit } from '#lib/species.js';
	import { WEIGHT_UNITS, type Species, type WeightUnit } from '#lib/activityTypes.js';

	let { form }: { form: ActionData } = $props();
	let loading = $state(false);
	const locale = getLocale();

	// Preselect dog so the common path is one tap fewer; the field is still
	// posted, so the server-side species requirement still holds. A failed post
	// (no-JS round trip) echoes both values back; capture them once at setup.
	// svelte-ignore state_referenced_locally
	let species = $state<Species | ''>(form?.species ?? 'dog');
	let labels = $derived(speciesLabels(locale, species || 'dog'));

	// svelte-ignore state_referenced_locally
	let unitTouched = $state(form?.weightUnit != null);
	// svelte-ignore state_referenced_locally
	let weightUnit = $state<WeightUnit>(form?.weightUnit ?? 'lbs');
	$effect(() => {
		if (!unitTouched) weightUnit = defaultWeightUnit(species || 'dog');
	});

	let errorAlertEl = $state<HTMLElement | null>(null);
	$effect(() => {
		if (form?.error) errorAlertEl?.scrollIntoView({ behavior: 'smooth', block: 'center' });
	});
</script>

<svelte:head>
	<title>{t(locale, 'page.companion.new.pageTitle')}</title>
</svelte:head>

<div class="max-w-3xl mx-auto space-y-6">
	<Button href="/" variant="ghost" size="sm" class="gap-1.5 -ml-2 mb-4">
		<ChevronLeft class="h-4 w-4" />
		<span class="hidden sm:inline">{t(locale, 'page.companion.edit.backToCompanions')}</span>
	</Button>

	<PageHeader
		title={t(locale, 'page.companion.new.heading')}
		subtitle={t(locale, 'page.companion.new.subheading')}
		tint="primary"
	>
		{#snippet icon()}<PawPrint class="h-5 w-5" />{/snippet}
	</PageHeader>

	{#if form?.error}
		<div bind:this={errorAlertEl}>
			<Alert variant="coral">
				<AlertDescription>{form.error}</AlertDescription>
			</Alert>
		</div>
	{/if}

	<form
		method="POST"
		use:enhance={() => {
			loading = true;
			return async ({ update }) => {
				loading = false;
				await update();
			};
		}}
		class="space-y-6"
	>
		<!-- BASICS section -->
		<section class="space-y-4">
			<p class="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
				{t(locale, 'page.companion.edit.sectionBasics')}
			</p>

			<SpeciesPicker bind:value={species} />

			<div class="space-y-1.5">
				<Label for="name">
					{t(locale, 'page.companion.labelName')} <span class="text-coral">*</span>
				</Label>
				<Input
					id="name"
					name="name"
					type="text"
					autocomplete="off"
					placeholder={t(locale, 'page.companion.placeholderName')}
					required
				/>
			</div>

			<div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
				<div class="space-y-1.5">
					<Label for="breed">{labels.breedLabel}</Label>
					<Input
						id="breed"
						name="breed"
						type="text"
						autocomplete="off"
						placeholder={labels.breedPlaceholder}
					/>
				</div>
				<div class="space-y-1.5">
					<Label for="sex">{t(locale, 'page.companion.labelSex')}</Label>
					<Select id="sex" name="sex">
						<option value="">{t(locale, 'page.companion.sexUnknown')}</option>
						<option value="male">{t(locale, 'enum.sex.male')}</option>
						<option value="female">{t(locale, 'enum.sex.female')}</option>
					</Select>
				</div>
			</div>

			<div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
				<div class="space-y-1.5">
					<Label for="dob">{t(locale, 'page.companion.labelDob')}</Label>
					<Input
						id="dob"
						name="dob"
						type="date"
						autocomplete="off"
						max={page.data.today}
						value={form?.dob ?? ''}
					/>
					<label class="flex items-center gap-2 cursor-pointer text-sm text-foreground">
						<input
							type="checkbox"
							name="dobApproximate"
							checked={form?.dobApproximate ?? false}
							class="rounded border-input"
						/>
						{t(locale, 'page.companion.labelDobApproximate')}
					</label>
				</div>
				<div class="space-y-1.5">
					<Label for="weightUnit">{t(locale, 'page.companion.labelWeightUnit')}</Label>
					<Select
						id="weightUnit"
						name="weightUnit"
						value={weightUnit}
						onchange={(e) => {
							unitTouched = true;
							weightUnit = (e.currentTarget as HTMLSelectElement).value as WeightUnit;
						}}
					>
						{#each WEIGHT_UNITS as u (u)}
							<option value={u}>{u}</option>
						{/each}
					</Select>
				</div>
			</div>

			<div class="space-y-1.5">
				<Label for="homecomingDate">{t(locale, 'page.companion.labelHomecoming')}</Label>
				<Input
					id="homecomingDate"
					name="homecomingDate"
					type="date"
					autocomplete="off"
					max={page.data.today}
					value={form?.homecomingDate ?? ''}
				/>
			</div>

			<div class="space-y-1.5">
				<Label for="microchip">{t(locale, 'page.companion.labelMicrochip')}</Label>
				<Input
					id="microchip"
					name="microchip"
					type="text"
					autocomplete="off"
					placeholder={t(locale, 'page.companion.placeholderMicrochip')}
				/>
			</div>
		</section>

		<Separator />

		<!-- ABOUT section -->
		<section class="space-y-4">
			<p class="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
				{t(locale, 'page.companion.edit.sectionAbout')}
			</p>
			<div class="space-y-1.5">
				<Label for="bio">{t(locale, 'page.companion.labelBio')}</Label>
				<MarkdownTextarea
					id="bio"
					name="bio"
					placeholder={t(locale, 'page.companion.placeholderBio')}
					rows={4}
				/>
			</div>
		</section>

		<div class="flex gap-3 pt-2">
			<Button type="submit" disabled={loading}>
				{loading ? t(locale, 'common.saving') : t(locale, 'page.companion.new.submit')}
			</Button>
			<Button href="/" variant="outline">{t(locale, 'common.cancel')}</Button>
		</div>
	</form>
</div>
