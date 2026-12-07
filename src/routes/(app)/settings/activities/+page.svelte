<script lang="ts">
	import type { PageData, ActionData } from './$types';
	import { enhance } from '$app/forms';
	import { Archive, ArchiveRestore, Pencil, Shapes } from '@lucide/svelte';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import LocalTime from '#lib/components/LocalTime.svelte';
	import CustomActivityForm from '#lib/components/settings/CustomActivityForm.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Card, CardHeader, CardTitle, CardContent } from '#lib/components/ui/card/index.js';
	import { t, getLocale } from '#lib/i18n/index.js';
	import { eventIcon } from '#lib/i18n/labels.js';
	import { formatMinutes } from '#lib/customActivities.js';

	let { data, form }: { data: PageData; form: ActionData } = $props();
	const locale = getLocale();

	let editingId = $state<string | null>(null);

	const active = $derived(data.managedActivities.filter((a) => !a.archivedAt));
	const archived = $derived(data.managedActivities.filter((a) => a.archivedAt));
	const pageError = $derived(form?.activityError && form.editId === null ? form.activityError : '');
</script>

<svelte:head>
	<title>{t(locale, 'activities.title')} | EinVault</title>
</svelte:head>

<div class="max-w-3xl mx-auto space-y-6">
	<PageHeader
		title={t(locale, 'activities.title')}
		subtitle={t(locale, 'activities.subtitle')}
		tint="gold"
	>
		{#snippet icon()}<Shapes class="h-5 w-5" />{/snippet}
	</PageHeader>

	{#if pageError}
		<div
			role="alert"
			class="rounded-lg border border-coral/30 bg-coral/10 px-4 py-3 text-sm text-coral"
		>
			{pageError}
		</div>
	{/if}

	<Card>
		<CardHeader>
			<CardTitle>{t(locale, 'activities.add')}</CardTitle>
		</CardHeader>
		<CardContent>
			<CustomActivityForm error={form?.editId === 'new' ? form.activityError : undefined} />
		</CardContent>
	</Card>

	{#if active.length === 0}
		<p class="text-sm text-muted-foreground">{t(locale, 'activities.empty')}</p>
	{:else}
		<div class="divide-y divide-border rounded-xl border bg-card">
			{#each active as activity (activity.id)}
				<div class="px-4 py-3" data-activity={activity.name}>
					{#if editingId === activity.id}
						<CustomActivityForm
							{activity}
							error={form?.editId === activity.id ? form.activityError : undefined}
							oncancel={() => (editingId = null)}
							ondone={() => (editingId = null)}
						/>
					{:else}
						<div class="flex items-center gap-3">
							<span
								class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gold/15 text-lg"
							>
								{eventIcon({ type: 'other', customActivity: activity })}
							</span>
							<div class="min-w-0 flex-1">
								<p class="font-medium truncate">{activity.name}</p>
								<p class="text-xs text-muted-foreground">
									{#if activity.sessions > 0}
										{t(
											locale,
											activity.sessions === 1
												? 'activities.sessions.one'
												: 'activities.sessions.other',
											{ count: activity.sessions }
										)}
										{#if activity.totalMinutes > 0}
											· {formatMinutes(activity.totalMinutes)}
										{/if}
										{#if activity.lastLoggedAt}
											· {t(locale, 'activities.lastOn')}
											<LocalTime date={activity.lastLoggedAt} format="date" />
										{/if}
									{:else}
										{t(locale, 'activities.notLogged')}
									{/if}
								</p>
							</div>
							<div class="flex items-center gap-1">
								<Button
									type="button"
									variant="ghost"
									size="icon"
									aria-label={t(locale, 'common.edit')}
									title={t(locale, 'common.edit')}
									onclick={() => (editingId = activity.id)}
								>
									<Pencil class="h-4 w-4" />
								</Button>
								<form method="POST" action="?/archive" use:enhance>
									<input type="hidden" name="id" value={activity.id} />
									<Button
										type="submit"
										variant="ghost"
										size="icon"
										aria-label={t(locale, 'activities.archive')}
										title={t(locale, 'activities.archive')}
									>
										<Archive class="h-4 w-4" />
									</Button>
								</form>
							</div>
						</div>
					{/if}
				</div>
			{/each}
		</div>
	{/if}

	{#if archived.length > 0}
		<details class="rounded-xl border bg-card">
			<summary class="cursor-pointer px-4 py-3 text-sm font-medium">
				{t(locale, 'activities.archived')} ({archived.length})
			</summary>
			<div class="divide-y divide-border border-t">
				{#each archived as activity (activity.id)}
					<div class="flex items-center gap-3 px-4 py-3" data-activity={activity.name}>
						<span
							class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-muted text-lg"
						>
							{eventIcon({ type: 'other', customActivity: activity })}
						</span>
						<p class="min-w-0 flex-1 truncate font-medium text-muted-foreground">
							{activity.name}
						</p>
						<form method="POST" action="?/unarchive" use:enhance>
							<input type="hidden" name="id" value={activity.id} />
							<Button type="submit" variant="outline" size="sm">
								<ArchiveRestore class="h-4 w-4" />
								{t(locale, 'activities.unarchive')}
							</Button>
						</form>
					</div>
				{/each}
			</div>
		</details>
	{/if}
</div>
