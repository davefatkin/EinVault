<script lang="ts">
	import type { PageData, ActionData } from './$types';
	import { Settings } from '@lucide/svelte';
	import AccountCard from '#lib/components/settings/AccountCard.svelte';
	import LanguageCard from '#lib/components/settings/LanguageCard.svelte';
	import AppearanceCard from '#lib/components/settings/AppearanceCard.svelte';
	import CalendarFeedCard from '#lib/components/settings/CalendarFeedCard.svelte';
	import ApiTokensCard from '#lib/components/settings/ApiTokensCard.svelte';
	import SettingsLinkCard from '#lib/components/settings/SettingsLinkCard.svelte';
	import GettingStartedCard from '#lib/components/settings/GettingStartedCard.svelte';
	import ReminderUndoCard from '#lib/components/settings/ReminderUndoCard.svelte';
	import NotificationsCard from '#lib/components/settings/NotificationsCard.svelte';
	import DefaultRecurrenceCard from '#lib/components/settings/DefaultRecurrenceCard.svelte';
	import SecurityCard from '#lib/components/settings/SecurityCard.svelte';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import { t, getLocale } from '#lib/i18n/index.js';
	import type { Theme } from '#lib/theme.js';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	const locale = getLocale();
</script>

<svelte:head>
	<title>{t(locale, 'page.settings.title')} | EinVault</title>
</svelte:head>

<div class="max-w-3xl mx-auto space-y-6">
	<PageHeader
		title={t(locale, 'page.settings.title')}
		subtitle={t(locale, 'page.settings.subtitle')}
		tint="muted"
	>
		{#snippet icon()}<Settings class="h-5 w-5" />{/snippet}
	</PageHeader>

	<AccountCard
		user={data.user}
		immichEnabled={data.immichEnabled ?? false}
		successMessage={form?.accountSuccess ? t(locale, 'page.settings.accountUpdated') : undefined}
		errorMessage={form?.accountError}
	/>

	<LanguageCard
		currentLocale={data.demoMode ? (data.locale ?? 'en') : (data.user?.locale ?? 'en')}
		currentTimeFormat={data.user?.timeFormat ?? null}
		demoMode={data.demoMode}
	/>

	<AppearanceCard currentTheme={(data.user?.theme as Theme) ?? 'system'} demoMode={data.demoMode} />

	<ReminderUndoCard
		currentValue={data.user?.reminderUndoSeconds ?? null}
		defaultSeconds={data.reminderUndoDefault}
		successMessage={form?.reminderUndoSuccess
			? t(locale, 'page.settings.reminderUndoUpdated')
			: undefined}
		errorMessage={form?.reminderUndoError}
	/>

	{#if data.gettingStarted}
		<GettingStartedCard
			showing={data.gettingStarted.showing}
			complete={data.gettingStarted.complete}
			doneCount={data.gettingStarted.doneCount}
		/>
	{/if}

	{#if data.mailEnabled || data.ntfyEnabled}
		<NotificationsCard
			reminderEnabled={data.user?.notifyReminderEmail ?? false}
			shiftEnabled={data.user?.notifyShiftEmail ?? false}
			celebrationEnabled={data.user?.notifyCelebrationEmail ?? false}
			incidentEnabled={data.user?.notifyIncidentEmail ?? true}
			showCelebrations={data.user?.role !== 'caretaker'}
			hasEmail={Boolean(data.user?.email)}
			mailEnabled={data.mailEnabled}
			ntfyEnabled={data.ntfyEnabled}
			ntfyTopic={data.user?.ntfyTopic ?? null}
			successMessage={form?.notificationsSuccess
				? t(locale, 'page.settings.notificationsUpdated')
				: undefined}
			errorMessage={form?.notificationsError}
			testSuccessMessage={form?.notificationsTestSuccess
				? t(locale, 'page.settings.testSent')
				: undefined}
			testErrorMessage={form?.notificationsTestError}
		/>
	{/if}

	<DefaultRecurrenceCard
		currentValue={data.user?.defaultRecurrenceUnit ?? null}
		successMessage={form?.defaultRecurrenceSuccess
			? t(locale, 'page.settings.defaultRecurrenceUpdated')
			: undefined}
		errorMessage={form?.defaultRecurrenceError}
	/>

	<SettingsLinkCard
		title={t(locale, 'quickLogs.title')}
		description={t(locale, 'quickLogs.settingsLinkDescription')}
		actionLabel={t(locale, 'quickLogs.manage')}
		href="/settings/quick-logs"
	/>

	<SettingsLinkCard
		title={t(locale, 'activities.title')}
		description={t(locale, 'activities.settingsLinkDescription')}
		actionLabel={t(locale, 'activities.manage')}
		href="/settings/activities"
	/>

	{#if data.calendarFeedAvailable}
		<CalendarFeedCard
			calendarToken={form?.calendarToken}
			calendarFeedEnabled={data.calendarFeedEnabled}
			timezoneProblem={data.calendarTimezoneProblem}
			detailsAvailable={true}
			calendarFeedDetails={data.calendarFeedDetails}
		/>
	{/if}

	{#if data.apiTokensAvailable}
		<ApiTokensCard tokens={data.apiTokens} apiAccessEnabled={data.apiAccessEnabled} {form} />
	{/if}

	<SecurityCard
		totpEnabled={data.user?.totpEnabled ?? false}
		available={data.twoFactorAvailable}
		enforced={data.twoFactorEnforced}
		{form}
	/>
</div>
