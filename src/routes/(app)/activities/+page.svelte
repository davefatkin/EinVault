<script lang="ts">
	import type { ActionData, PageData } from './$types';
	import { enhance } from '$app/forms';
	import { refreshAll } from '$app/navigation';
	import {
		BookOpen,
		ExternalLink,
		Plus,
		BarChart3,
		ChevronLeft,
		ChevronRight,
		Pencil,
		Trash2
	} from '@lucide/svelte';
	import { t, getLocale } from '#lib/i18n/index.js';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import MarkdownTextarea from '#lib/components/MarkdownTextarea.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import { Card, CardContent, CardHeader } from '#lib/components/ui/card/index.js';
	import { renderMarkdown } from '#lib/markdown.js';
	import LocalTime from '#lib/components/LocalTime.svelte';
	import PaperlessPicker from '#lib/components/PaperlessPicker.svelte';
	import { DOCUMENT_ACCEPT, importFromPaperless, uploadDocument } from '#lib/documentsApi.js';
	import { DOCUMENT_CATEGORIES } from '#lib/activityTypes.js';
	import { customActivityDisplayIcon, documentCategoryLabel } from '#lib/i18n/labels.js';

	let { data, form }: { data: PageData; form: ActionData } = $props();
	const locale = getLocale();
	let showForm = $state(false);
	let editingId = $state<string | null>(null);
	let editingActivity = $derived(
		data.activities.find((activity) => activity.id === editingId) ?? null
	);
	let createName = $state('');
	let createDescription = $state('');
	let createLinks = $state('');
	let createWhereToDo = $state('');
	let createDocumentIds = $state<string[]>([]);
	let createFiles = $state<File[]>([]);
	let createPaperless = $state<{ paperlessId: number; title: string }[]>([]);
	let createUploadCompanionId = $state('');
	let createCategory = $state('other');
	let createFileInput = $state<HTMLInputElement | null>(null);
	let createSaving = $state(false);
	let createAttachmentError = $state('');
	let editName = $state('');
	let editDescription = $state('');
	let editLinks = $state('');
	let editWhereToDo = $state('');
	let editDocumentIds = $state<string[]>([]);
	let editFiles = $state<File[]>([]);
	let editPaperless = $state<{ paperlessId: number; title: string }[]>([]);
	let editUploadCompanionId = $state('');
	let editCategory = $state('other');
	let editFileInput = $state<HTMLInputElement | null>(null);
	let editSaving = $state(false);
	let paperlessOpen = $state(false);
	let paperlessTarget = $state<'create' | 'edit'>('edit');
	let editAttachmentError = $state('');

	function startEditing(activity: (typeof data.activities)[number]) {
		editingId = activity.id;
		editName = activity.name;
		editDescription = activity.description ?? '';
		editLinks = activity.links?.join('\n') ?? '';
		editWhereToDo = activity.whereToDo ?? '';
		editDocumentIds = activity.documents.map((document) => document.id);
		editFiles = [];
		editPaperless = [];
		editUploadCompanionId = data.companions[0]?.id ?? '';
		editCategory = 'other';
		editFileInput = null;
		editAttachmentError = '';
	}

	function startCreating() {
		editingId = null;
		showForm = true;
		createUploadCompanionId ||= data.companions[0]?.id ?? '';
		createAttachmentError = '';
	}

	function toggleEditDocument(id: string, checked: boolean) {
		editDocumentIds = checked
			? [...new Set([...editDocumentIds, id])]
			: editDocumentIds.filter((documentId) => documentId !== id);
	}

	function toggleCreateDocument(id: string, checked: boolean) {
		createDocumentIds = checked
			? [...new Set([...createDocumentIds, id])]
			: createDocumentIds.filter((documentId) => documentId !== id);
	}

	async function postDocumentAction(
		action: 'linkDocument' | 'unlinkDocument',
		activityId: string,
		documentId: string
	) {
		const body = new FormData();
		body.set('customActivityId', activityId);
		body.set('documentId', documentId);
		const response = await fetch(`?/` + action, { method: 'POST', body });
		return response.ok;
	}

	async function syncEditDocuments(activityId: string, currentIds: string[]) {
		if (!editUploadCompanionId && (editFiles.length > 0 || editPaperless.length > 0)) {
			editAttachmentError = t(locale, 'page.activities.chooseCompanion');
			return;
		}
		const desired = new Set(currentIds);
		const remainingFiles: File[] = [];
		for (const file of editFiles) {
			const uploaded = await uploadDocument(
				editUploadCompanionId,
				file,
				{ category: editCategory as (typeof DOCUMENT_CATEGORIES)[number] },
				locale
			);
			if (!uploaded.ok) {
				editAttachmentError = uploaded.message;
				remainingFiles.push(file);
				continue;
			}
			desired.add(uploaded.value.id);
		}
		const remainingPaperless: { paperlessId: number; title: string }[] = [];
		for (const pick of editPaperless) {
			const imported = await importFromPaperless(editUploadCompanionId, pick.paperlessId, locale, {
				category: editCategory as (typeof DOCUMENT_CATEGORIES)[number]
			});
			if (!imported.ok) {
				editAttachmentError = imported.message;
				remainingPaperless.push(pick);
				continue;
			}
			desired.add(imported.value.id);
		}
		const original = new Set(editingActivity?.documents.map((document) => document.id) ?? []);
		for (const id of desired)
			if (!original.has(id)) await postDocumentAction('linkDocument', activityId, id);
		for (const id of original)
			if (!desired.has(id)) await postDocumentAction('unlinkDocument', activityId, id);
		editFiles = remainingFiles;
		editPaperless = remainingPaperless;
		editDocumentIds = [...desired];
		if (remainingFiles.length === 0 && editFileInput) editFileInput.value = '';
		await refreshAll();
	}

	async function syncCreateDocuments(activityId: string) {
		editDocumentIds = createDocumentIds;
		editFiles = createFiles;
		editPaperless = createPaperless;
		editUploadCompanionId = createUploadCompanionId;
		editCategory = createCategory;
		editAttachmentError = '';
		await syncEditDocuments(activityId, createDocumentIds);
		createFiles = editFiles;
		createPaperless = editPaperless;
		createDocumentIds = editDocumentIds;
		createAttachmentError = editAttachmentError;
		if (createFiles.length === 0 && createFileInput) createFileInput.value = '';
	}
	const documentUrl = (document: { companionId: string; filename: string }) =>
		`/api/documents/${document.companionId}/${document.filename}`;
</script>

<svelte:head><title>{t(locale, 'page.activities.title')} | EinVault</title></svelte:head>

<div class="max-w-4xl mx-auto space-y-6">
	<PageHeader
		title={t(locale, 'page.activities.title')}
		subtitle={t(locale, 'page.activities.subtitle')}
		tint="gold"
	>
		{#snippet icon()}<BookOpen class="h-5 w-5" />{/snippet}
	</PageHeader>

	{#if data.user?.role === 'admin'}
		<div class="flex justify-end">
			<Button onclick={() => (showForm ? (showForm = false) : startCreating())}>
				<Plus class="h-4 w-4 mr-1.5" />{t(locale, 'page.activities.add')}
			</Button>
		</div>
	{/if}

	{#if form?.success}
		<div
			role="status"
			class="rounded-lg border border-teal/30 bg-teal/10 px-4 py-3 text-sm text-teal"
		>
			{t(locale, 'page.activities.created')}
		</div>
	{/if}
	{#if form?.error}
		<div
			role="alert"
			class="rounded-lg border border-coral/30 bg-coral/10 px-4 py-3 text-sm text-coral"
		>
			{form.error}
		</div>
	{/if}

	{#if showForm && data.user?.role === 'admin'}
		<Card>
			<CardHeader>
				<h2 class="font-semibold">{t(locale, 'page.activities.newTitle')}</h2>
			</CardHeader>
			<CardContent>
				<form
					method="POST"
					action="?/create"
					use:enhance={() =>
						async ({ result, update }) => {
							createSaving = true;
							createAttachmentError = '';
							try {
								await update({ reset: false });
								if (result.type === 'success') {
									const payload = result.data as { activityId?: string };
									if (payload.activityId) await syncCreateDocuments(payload.activityId);
									if (!createAttachmentError) {
										createName = '';
										createDescription = '';
										createLinks = '';
										createWhereToDo = '';
										createDocumentIds = [];
										createFiles = [];
										createPaperless = [];
										if (createFileInput) createFileInput.value = '';
										showForm = false;
									}
								}
							} finally {
								createSaving = false;
							}
						}}
					class="space-y-4"
				>
					<div class="space-y-1.5">
						<Label for="activity-name">{t(locale, 'page.activities.name')}</Label>
						<Input
							id="activity-name"
							name="name"
							required
							maxlength={120}
							placeholder="Mantrailing"
							bind:value={createName}
						/>
					</div>
					<div class="space-y-1.5">
						<Label for="activity-description">{t(locale, 'page.activities.description')}</Label>
						<MarkdownTextarea
							id="activity-description"
							name="description"
							rows={6}
							placeholder={t(locale, 'page.activities.descriptionPlaceholder')}
							bind:value={createDescription}
						/>
					</div>
					<div class="space-y-1.5">
						<Label for="activity-links">{t(locale, 'page.activities.links')}</Label>
						<Textarea
							id="activity-links"
							name="links"
							rows={3}
							placeholder="https://example.com/anleitung"
							value={createLinks}
							oninput={(event) => (createLinks = event.currentTarget.value)}
						/>
						<p class="text-xs text-muted-foreground">{t(locale, 'page.activities.linksHint')}</p>
					</div>
					<div class="space-y-1.5">
						<Label for="activity-where">{t(locale, 'page.activities.whereToDo')}</Label>
						<Input
							id="activity-where"
							name="whereToDo"
							maxlength={500}
							placeholder={t(locale, 'page.activities.wherePlaceholder')}
							bind:value={createWhereToDo}
						/>
					</div>
					<div class="space-y-3 rounded-xl border border-border p-4">
						<h3 class="font-semibold">{t(locale, 'page.activities.attachments')}</h3>
						<input
							bind:this={createFileInput}
							type="file"
							multiple
							accept={DOCUMENT_ACCEPT}
							disabled={createSaving}
							onchange={(event) => (createFiles = Array.from(event.currentTarget.files ?? []))}
							class="block w-full text-sm file:mr-3 file:rounded-md file:border file:border-input file:bg-background file:px-3 file:py-1.5 file:text-sm"
						/>
						<p class="text-xs text-muted-foreground">
							{t(locale, 'page.activities.attachmentsHint')}
						</p>
						{#if createFiles.length > 0 || createPaperless.length > 0}
							<Label for="create-activity-category">{t(locale, 'attachments.category')}</Label>
							<select
								id="create-activity-category"
								bind:value={createCategory}
								disabled={createSaving}
								class="block w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
							>
								{#each DOCUMENT_CATEGORIES as category (category)}<option value={category}>
										{documentCategoryLabel(locale, category)}
									</option>{/each}
							</select>
						{/if}
						<div class="flex flex-wrap gap-2 items-end">
							<div class="flex-1 min-w-48 space-y-1.5">
								<Label for="create-upload-companion">
									{t(locale, 'page.activities.uploadFor')}
								</Label><select
									id="create-upload-companion"
									bind:value={createUploadCompanionId}
									disabled={createSaving}
									class="h-9 w-full rounded-xl border border-input bg-card px-3 text-sm"
								>
									{#each data.companions as companion (companion.id)}<option value={companion.id}>
											{companion.name}
										</option>{/each}
								</select>
							</div>
							{#if data.paperlessEnabled}<Button
									type="button"
									variant="outline"
									disabled={createSaving}
									onclick={() => {
										paperlessTarget = 'create';
										paperlessOpen = true;
									}}
								>
									{t(locale, 'paperless.picker.button')}
								</Button>{/if}
						</div>
						{#if data.documents.length > 0}<fieldset class="space-y-1.5">
								<legend class="text-sm font-medium">{t(locale, 'attachments.existing')}</legend>
								<div
									class="max-h-40 space-y-1 overflow-y-auto rounded-md border border-input px-3 py-2"
								>
									{#each data.documents as document (document.id)}<label
											class="flex items-center gap-2 text-sm"
										>
											<input
												type="checkbox"
												disabled={createSaving}
												checked={createDocumentIds.includes(document.id)}
												onchange={(event) =>
													toggleCreateDocument(document.id, event.currentTarget.checked)}
											/><span class="min-w-0 truncate">
												{document.title} · {document.companion.name}
											</span>
										</label>{/each}
								</div>
							</fieldset>{/if}
						{#if createFiles.length > 0 || createPaperless.length > 0}<ul class="space-y-1 text-sm">
								{#each createFiles as file (file.name)}<li>
										{file.name}
									</li>{/each}{#each createPaperless as pick (pick.paperlessId)}<li>
										{pick.title}
									</li>{/each}
							</ul>{/if}
						{#if createAttachmentError}<p class="text-sm text-coral">
								{createAttachmentError}
							</p>{/if}
					</div>
					<div class="flex gap-2">
						<Button type="submit" disabled={createSaving}>{t(locale, 'common.save')}</Button>
						<Button
							type="button"
							variant="outline"
							disabled={createSaving}
							onclick={() => (showForm = false)}
						>
							{t(locale, 'common.cancel')}
						</Button>
					</div>
				</form>
			</CardContent>
		</Card>
	{/if}

	{#if editingActivity && data.user?.role === 'admin'}
		<Card>
			<CardHeader>
				<h2 class="font-semibold">{t(locale, 'page.activities.editTitle')}</h2>
			</CardHeader>
			<CardContent>
				<form
					method="POST"
					action="?/update"
					use:enhance={() =>
						async ({ result, update }) => {
							editSaving = true;
							editAttachmentError = '';
							try {
								await update({ reset: false });
								if (result.type === 'success') {
									await syncEditDocuments(editingActivity.id, editDocumentIds);
									if (!editAttachmentError) editingId = null;
								}
							} finally {
								editSaving = false;
							}
						}}
					class="space-y-4"
				>
					<input type="hidden" name="id" value={editingActivity.id} />
					<div class="space-y-1.5">
						<Label for="edit-activity-name">{t(locale, 'page.activities.name')}</Label><Input
							id="edit-activity-name"
							name="name"
							required
							maxlength={120}
							bind:value={editName}
						/>
					</div>
					<div class="space-y-1.5">
						<Label for="edit-activity-description">
							{t(locale, 'page.activities.description')}
						</Label><MarkdownTextarea
							id="edit-activity-description"
							name="description"
							rows={6}
							bind:value={editDescription}
						/>
					</div>
					<div class="space-y-1.5">
						<Label for="edit-activity-links">{t(locale, 'page.activities.links')}</Label><Textarea
							id="edit-activity-links"
							name="links"
							rows={3}
							value={editLinks}
							oninput={(event) => (editLinks = event.currentTarget.value)}
						/>
						<p class="text-xs text-muted-foreground">{t(locale, 'page.activities.linksHint')}</p>
					</div>
					<div class="space-y-1.5">
						<Label for="edit-activity-where">{t(locale, 'page.activities.whereToDo')}</Label><Input
							id="edit-activity-where"
							name="whereToDo"
							maxlength={500}
							bind:value={editWhereToDo}
						/>
					</div>
					<div class="space-y-3 rounded-xl border border-border p-4">
						<h3 class="font-semibold">{t(locale, 'page.activities.attachments')}</h3>
						<div class="space-y-1.5">
							<Label for="activity-files">{t(locale, 'attachments.files')}</Label>
							<input
								id="activity-files"
								type="file"
								multiple
								accept={DOCUMENT_ACCEPT}
								bind:this={editFileInput}
								disabled={editSaving}
								onchange={(event) => (editFiles = Array.from(event.currentTarget.files ?? []))}
								class="block w-full text-sm file:mr-3 file:rounded-md file:border file:border-input file:bg-background file:px-3 file:py-1.5 file:text-sm"
							/>
							<p class="text-xs text-muted-foreground">
								{t(locale, 'page.activities.attachmentsHint')}
							</p>
							{#if editFiles.length > 0 || editPaperless.length > 0}
								<Label for="activity-category">{t(locale, 'attachments.category')}</Label>
								<select
									id="activity-category"
									bind:value={editCategory}
									disabled={editSaving}
									class="block w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
								>
									{#each DOCUMENT_CATEGORIES as category (category)}
										<option value={category}>{documentCategoryLabel(locale, category)}</option>
									{/each}
								</select>
							{/if}
						</div>
						<div class="flex flex-wrap gap-2 items-end">
							<div class="flex-1 min-w-48 space-y-1.5">
								<Label for="activity-upload-companion">
									{t(locale, 'page.activities.uploadFor')}
								</Label><select
									id="activity-upload-companion"
									bind:value={editUploadCompanionId}
									disabled={editSaving}
									class="h-9 w-full rounded-xl border border-input bg-card px-3 text-sm"
								>
									{#each data.companions as companion (companion.id)}<option value={companion.id}>
											{companion.name}
										</option>{/each}
								</select>
							</div>
							{#if data.paperlessEnabled}
								<Button
									type="button"
									variant="outline"
									disabled={editSaving}
									onclick={() => {
										paperlessTarget = 'edit';
										paperlessOpen = true;
									}}
								>
									{t(locale, 'paperless.picker.button')}
								</Button>
							{/if}
						</div>
						{#if editFiles.length > 0 || editPaperless.length > 0}<ul class="space-y-1 text-sm">
								{#each editFiles as file (file.name)}<li>
										{file.name}
									</li>{/each}{#each editPaperless as pick (pick.paperlessId)}<li>
										{pick.title}
									</li>{/each}
							</ul>{/if}
						{#if data.documents.length > 0}
							<fieldset class="space-y-1.5">
								<legend class="text-sm font-medium">{t(locale, 'attachments.existing')}</legend>
								<div
									class="max-h-40 space-y-1 overflow-y-auto rounded-md border border-input px-3 py-2"
								>
									{#each data.documents as document (document.id)}<label
											class="flex items-center gap-2 text-sm"
										>
											<input
												type="checkbox"
												disabled={editSaving}
												checked={editDocumentIds.includes(document.id)}
												onchange={(event) =>
													toggleEditDocument(document.id, event.currentTarget.checked)}
											/><span class="min-w-0 truncate">
												{document.title} · {document.companion.name}
											</span>
										</label>{/each}
								</div>
							</fieldset>
						{/if}
						{#if editAttachmentError}<p class="text-sm text-coral">{editAttachmentError}</p>{/if}
					</div>
					<div class="flex gap-2">
						<Button type="submit" disabled={editSaving}>{t(locale, 'common.save')}</Button><Button
							type="button"
							variant="outline"
							onclick={() => (editingId = null)}
						>
							{t(locale, 'common.cancel')}
						</Button>
					</div>
				</form>
			</CardContent>
		</Card>
	{/if}

	{#if data.user?.role === 'admin' && data.documents.length === 0 && data.companions.length > 0}
		<Card>
			<CardContent class="py-4 space-y-3">
				<p class="text-sm text-muted-foreground">{t(locale, 'page.activities.noDocuments')}</p>
				<div class="flex flex-wrap gap-2">
					{#each data.companions as companion (companion.id)}
						<Button href={`/${companion.id}/documents`} variant="outline" size="sm">
							{t(locale, 'page.activities.manageDocuments', { name: companion.name })}
						</Button>
					{/each}
				</div>
			</CardContent>
		</Card>
	{/if}

	{#if data.activities.length > 0}
		<section class="space-y-3">
			<h2 class="font-display text-lg font-bold">{t(locale, 'page.activities.overviewTitle')}</h2>
			<div class="grid gap-4 md:grid-cols-2">
				{#each data.activities as activity (activity.id)}
					<Card>
						<CardHeader class="pb-3">
							<div class="flex items-center gap-2">
								<h3 class="font-semibold flex-1">{activity.name}</h3>
								{#if data.user?.role === 'admin'}
									<Button
										type="button"
										variant="ghost"
										size="sm"
										aria-label={t(locale, 'page.activities.edit')}
										onclick={() => startEditing(activity)}
									>
										<Pencil class="h-4 w-4" />
									</Button>
									<form
										method="POST"
										action="?/archive"
										onsubmit={(event) => {
											if (!window.confirm(t(locale, 'page.activities.deleteConfirm')))
												event.preventDefault();
										}}
									>
										<input type="hidden" name="id" value={activity.id} /><Button
											type="submit"
											variant="ghost"
											size="sm"
											aria-label={t(locale, 'page.activities.delete')}
										>
											<Trash2 class="h-4 w-4 text-coral" />
										</Button>
									</form>
								{/if}
							</div>
						</CardHeader>
						<CardContent class="space-y-3 text-sm">
							<div class="flex items-center gap-2 text-muted-foreground">
								<BarChart3 class="h-4 w-4" />
								<span>
									{t(locale, 'page.activities.loggedCount', { count: activity.logCount })}
								</span>
								{#if activity.lastLoggedAt}<span class="ml-auto text-xs">
										<LocalTime date={activity.lastLoggedAt} format="datetime" />
									</span>{/if}
							</div>
							{#if activity.description}
								<div class="prose prose-sm dark:prose-invert max-w-none">
									{@html renderMarkdown(activity.description)}
								</div>
							{/if}
							{#if activity.whereToDo}
								<p>
									<span class="font-medium">{t(locale, 'page.activities.whereToDo')}:</span>
									{activity.whereToDo}
								</p>
							{/if}
							{#if activity.links?.length}
								<div class="space-y-1.5">
									<p class="text-xs font-medium text-muted-foreground">
										{t(locale, 'page.activities.links')}
									</p>
									{#each activity.links as link}
										<a
											class="flex gap-1.5 text-primary hover:underline break-all"
											href={link}
											target="_blank"
											rel="noreferrer"
										>
											<ExternalLink class="h-4 w-4 shrink-0" />{link}
										</a>
									{/each}
								</div>
							{/if}
							{#if activity.documents.length > 0}
								<div class="space-y-1.5">
									<p class="text-xs font-medium text-muted-foreground">
										{t(locale, 'page.activities.documents')}
									</p>
									{#each activity.documents as document (document.id)}
										<div class="flex items-center gap-2">
											<a
												class="flex-1 flex gap-1.5 text-primary hover:underline break-all"
												href={documentUrl(document)}
												target="_blank"
												rel="noreferrer"
											>
												<ExternalLink class="h-4 w-4 shrink-0" />{document.title}
											</a>
										</div>
									{/each}
								</div>
							{/if}
						</CardContent>
					</Card>
				{/each}
			</div>
		</section>
	{/if}

	{#if data.activities.length === 0}
		<Card>
			<CardContent class="py-10 text-center text-sm text-muted-foreground">
				{t(locale, 'page.activities.empty')}
			</CardContent>
		</Card>
	{/if}

	<section class="space-y-3">
		<div class="flex items-center gap-2">
			<h2 class="font-display text-lg font-bold">{t(locale, 'page.activities.logTitle')}</h2>
			<span class="text-xs text-muted-foreground">{data.totalLogs}</span>
		</div>
		{#if data.logs.length === 0}
			<Card>
				<CardContent class="py-8 text-center text-sm text-muted-foreground">
					{t(locale, 'page.activities.noLogs')}
				</CardContent>
			</Card>
		{:else}
			<Card>
				<CardContent class="p-0">
					<div class="divide-y divide-border">
						{#each data.logs as log (log.id)}<div class="flex items-center gap-3 px-4 py-3 text-sm">
								<div
									class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gold/15 text-lg"
									aria-hidden="true"
								>
									{customActivityDisplayIcon(log.type, log.subtypes, log.customActivity?.name)}
								</div>
								<div class="flex-1 min-w-0">
									<p class="font-medium truncate">{log.customActivity?.name}</p>
									<p class="text-xs text-muted-foreground">
										{log.companion.name}{#if log.logger}
											· {log.logger.displayName}{/if}
									</p>
								</div>
								<LocalTime date={log.loggedAt} format="datetime" />
							</div>{/each}
					</div>
				</CardContent>
			</Card>
			<div class="flex items-center justify-center gap-3">
				<Button
					href={data.page > 1 ? `/activities?page=${data.page - 1}` : undefined}
					variant="outline"
					size="sm"
					disabled={data.page <= 1}
				>
					<ChevronLeft class="h-4 w-4" />
				</Button><span class="text-sm text-muted-foreground">
					{data.page} / {data.pageCount}
				</span><Button
					href={data.page < data.pageCount ? `/activities?page=${data.page + 1}` : undefined}
					variant="outline"
					size="sm"
					disabled={data.page >= data.pageCount}
				>
					<ChevronRight class="h-4 w-4" />
				</Button>
			</div>
		{/if}
	</section>
</div>

{#if paperlessOpen}
	<PaperlessPicker
		open={paperlessOpen}
		onpick={(paperlessId, title) => {
			if (paperlessTarget === 'create')
				createPaperless = [...createPaperless, { paperlessId, title }];
			else editPaperless = [...editPaperless, { paperlessId, title }];
			paperlessOpen = false;
		}}
		onclose={() => (paperlessOpen = false)}
	/>
{/if}
