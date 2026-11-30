<script lang="ts">
	import type { PageData, ActionData } from './$types';
	import { enhance } from '$app/forms';
	import LocalTime from '#lib/components/LocalTime.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Card, CardHeader, CardTitle, CardContent } from '#lib/components/ui/card/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Alert, AlertDescription } from '#lib/components/ui/alert/index.js';
	import { Select } from '#lib/components/ui/select/index.js';
	import { Plus, Users } from '@lucide/svelte';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import UserManageDrawer from '#lib/components/admin/UserManageDrawer.svelte';
	import { t, getLocale } from '#lib/i18n/index.js';
	import { COMMON_CURRENCIES } from '#lib/money.js';

	const locale = getLocale();

	let { data, form }: { data: PageData; form: ActionData } = $props();

	let showCreateForm = $state(false);
	let manageUserId = $state<string | null>(null);

	let manageUser = $derived(data.users.find((u) => u.id === manageUserId) ?? null);

	// The common ones, plus the saved value when it isn't among them.
	const currencyOptions = $derived<string[]>(
		(COMMON_CURRENCIES as readonly string[]).includes(data.currency)
			? [...COMMON_CURRENCIES]
			: [...COMMON_CURRENCIES, data.currency]
	);

	const roleBadge = { admin: 'primary', caretaker: 'teal', member: 'gold' } as const;

	// The add form explains the role it is about to give.
	let newRole = $state<'member' | 'admin' | 'caretaker'>('member');
	const roleHelp = {
		member: 'page.admin.roleHelpMember',
		admin: 'page.admin.roleHelpAdmin',
		caretaker: 'page.admin.roleHelpCaretaker'
	} as const;
</script>

<svelte:head>
	<title>{t(locale, 'page.admin.pageTitle')} | EinVault</title>
</svelte:head>

<div class="max-w-3xl mx-auto space-y-6">
	<PageHeader title={t(locale, 'page.admin.usersTitle')} tint="primary">
		{#snippet icon()}<Users class="h-5 w-5" />{/snippet}
		{#snippet actions()}
			<Button
				onclick={() => (showCreateForm = !showCreateForm)}
				variant={showCreateForm ? 'secondary' : 'default'}
				size="sm"
			>
				{#if !showCreateForm}<Plus class="h-4 w-4 mr-1.5" />{/if}
				{showCreateForm ? t(locale, 'common.cancel') : t(locale, 'page.admin.newUser')}
			</Button>
		{/snippet}
	</PageHeader>
	<p class="text-sm text-muted-foreground -mt-2">
		{data.users.length !== 1
			? t(locale, 'page.admin.accountCountPlural', { count: data.users.length })
			: t(locale, 'page.admin.accountCount', { count: data.users.length })}
	</p>

	{#if form?.createError}
		<Alert variant="coral">
			<AlertDescription>{form.createError}</AlertDescription>
		</Alert>
	{/if}

	{#if form?.createSuccess}
		<Alert variant="success">
			{#if form.createdRole === 'caretaker'}
				{@const createdId = form.createdUserId}
				<AlertDescription class="flex flex-wrap items-center justify-between gap-2">
					<span>{t(locale, 'page.admin.caretakerCreated')}</span>
					<Button variant="soft" size="sm" onclick={() => (manageUserId = createdId)}>
						{t(locale, 'page.admin.caretakerSetUp')}
					</Button>
				</AlertDescription>
			{:else}
				<AlertDescription>{t(locale, 'page.admin.userCreated')}</AlertDescription>
			{/if}
		</Alert>
	{/if}

	<!-- Create user form -->
	{#if showCreateForm}
		<Card class="animate-slide-up">
			<CardHeader>
				<CardTitle>{t(locale, 'page.admin.createUserTitle')}</CardTitle>
			</CardHeader>
			<CardContent>
				<form
					method="POST"
					action="?/create"
					use:enhance={() => {
						return ({ result, update }) => {
							update();
							if (result.type === 'success') {
								showCreateForm = false;
								newRole = 'member';
							}
						};
					}}
					class="space-y-4"
				>
					<div class="grid grid-cols-2 gap-4">
						<div class="space-y-1.5">
							<Label for="displayName">{t(locale, 'page.admin.labelDisplayName')}</Label>
							<Input id="displayName" name="displayName" type="text" autocomplete="name" required />
						</div>
						<div class="space-y-1.5">
							<Label for="username">{t(locale, 'page.admin.labelUsername')}</Label>
							<Input id="username" name="username" type="text" autocomplete="username" required />
						</div>
					</div>
					<div class="grid grid-cols-2 gap-4">
						<div class="space-y-1.5">
							<Label for="password">{t(locale, 'page.admin.labelPassword')}</Label>
							<Input
								id="password"
								name="password"
								type="password"
								autocomplete="new-password"
								required
								minlength={8}
							/>
						</div>
						<div class="space-y-1.5">
							<Label for="role">{t(locale, 'page.admin.labelRole')}</Label>
							<Select id="role" name="role" bind:value={newRole} aria-describedby="role-help">
								<option value="member">{t(locale, 'enum.role.member')}</option>
								<option value="admin">{t(locale, 'enum.role.admin')}</option>
								<option value="caretaker">{t(locale, 'enum.role.caretaker')}</option>
							</Select>
							<p id="role-help" class="text-xs text-muted-foreground">
								{t(locale, roleHelp[newRole])}
							</p>
						</div>
					</div>
					<Button type="submit">{t(locale, 'page.admin.createUserSubmit')}</Button>
				</form>
			</CardContent>
		</Card>
	{/if}

	<!-- Security section -->
	{#if form?.require2faSuccess || form?.currencySuccess}
		<Alert variant="success">
			<AlertDescription>{t(locale, 'common.saved')}</AlertDescription>
		</Alert>
	{/if}

	<Card>
		<CardHeader>
			<CardTitle>{t(locale, 'page.admin.securitySection')}</CardTitle>
		</CardHeader>
		<CardContent class="pt-0">
			<form method="POST" action="?/setRequire2fa" use:enhance class="space-y-3">
				<div class="space-y-1.5">
					<Label for="require2fa">{t(locale, 'page.admin.require2faLabel')}</Label>
					<Select
						id="require2fa"
						name="value"
						disabled={!data.twoFactorAvailable}
						onchange={(e) => (e.currentTarget as HTMLSelectElement).form?.requestSubmit()}
					>
						<option value="off" selected={data.require2fa === 'off'}>
							{t(locale, 'page.admin.require2faOff')}
						</option>
						<option value="admins" selected={data.require2fa === 'admins'}>
							{t(locale, 'page.admin.require2faAdmins')}
						</option>
						<option value="everyone" selected={data.require2fa === 'everyone'}>
							{t(locale, 'page.admin.require2faEveryone')}
						</option>
					</Select>
					<p class="text-xs text-muted-foreground">
						{#if !data.twoFactorAvailable}
							{t(locale, 'page.admin.require2faNoKey')}
						{:else}
							{t(locale, 'page.admin.require2faHelp')}
						{/if}
					</p>
				</div>
			</form>
			<form method="POST" action="?/setCurrency" use:enhance class="mt-4 space-y-3">
				<div class="space-y-1.5">
					<Label for="currency">{t(locale, 'page.admin.currencyLabel')}</Label>
					<Select
						id="currency"
						name="currency"
						onchange={(e) => (e.currentTarget as HTMLSelectElement).form?.requestSubmit()}
					>
						{#each currencyOptions as code (code)}
							<option value={code} selected={data.currency === code}>{code}</option>
						{/each}
					</Select>
					{#if form?.currencyError}
						<p class="text-xs text-coral">{form.currencyError}</p>
					{/if}
					<p class="text-xs text-muted-foreground">{t(locale, 'page.admin.currencyHelp')}</p>
				</div>
			</form>
		</CardContent>
	</Card>

	<!-- User list -->
	<Card class="divide-y divide-border">
		{#each data.users as user (user.id)}
			<div class="px-6 py-4 flex items-start justify-between gap-3">
				<div class="min-w-0">
					<div class="flex flex-wrap items-center gap-x-2 gap-y-1">
						<span class="font-medium text-foreground">{user.displayName}</span>
						<Badge variant="secondary" class="font-mono">{user.username}</Badge>
						<Badge variant={roleBadge[user.role]}>
							{t(
								locale,
								user.role === 'admin'
									? 'enum.role.admin'
									: user.role === 'caretaker'
										? 'enum.role.caretaker'
										: 'enum.role.member'
							)}
						</Badge>
						{#if !user.isActive}
							<Badge variant="coral">{t(locale, 'page.admin.inactiveBadge')}</Badge>
						{/if}
					</div>
					{#if user.email || user.phone}
						<p class="text-xs mt-0.5 text-muted-foreground">
							{#if user.email}<a href="mailto:{user.email}" class="hover:underline">
									{user.email}
								</a>{/if}
							{#if user.email && user.phone}&ensp;·&ensp;{/if}
							{#if user.phone}<a href="tel:{user.phone}" class="hover:underline">
									{user.phone}
								</a>{/if}
						</p>
					{/if}
					<p class="text-xs mt-0.5 text-muted-foreground">
						{t(locale, 'page.admin.joined')}
						<LocalTime date={user.createdAt} />
						{#if user.lastLoginAt}&nbsp;· {t(locale, 'page.admin.lastLogin')}
							<LocalTime date={user.lastLoginAt} />{/if}
					</p>
				</div>
				<Button variant="soft" size="sm" class="shrink-0" onclick={() => (manageUserId = user.id)}>
					{t(locale, 'page.admin.manage')}
				</Button>
			</div>
		{/each}
	</Card>
</div>

{#if manageUser}
	<UserManageDrawer
		user={manageUser}
		companions={data.companions}
		assignments={data.assignments}
		shifts={data.shifts}
		currentUserId={data.currentUserId}
		apiTokensEnabled={data.apiTokensEnabled}
		onclose={() => (manageUserId = null)}
	/>
{/if}
