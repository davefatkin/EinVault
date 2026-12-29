import { sql, relations } from 'drizzle-orm';
import {
	integer,
	sqliteTable,
	text,
	uniqueIndex,
	index,
	real,
	primaryKey,
	check,
	type AnySQLiteColumn
} from 'drizzle-orm/sqlite-core';
// Relative, not #lib: this file is loaded outside Vite (drizzle-kit, Playwright seed).
import {
	DAILY_EVENT_TYPES,
	WEIGHT_UNITS,
	SPECIES,
	DOCUMENT_CATEGORIES,
	EXPENSE_CATEGORIES
} from '../../activityTypes';
import { TIME_FORMATS } from '../../timeFormat';

// users

export const users = sqliteTable(
	'users',
	{
		id: text('id').primaryKey(),
		username: text('username').notNull().unique(),
		displayName: text('display_name').notNull(),
		passwordHash: text('password_hash'),
		calendarFeedToken: text('calendar_feed_token'),
		calendarFeedDetails: integer('calendar_feed_details', { mode: 'boolean' })
			.notNull()
			.default(false),
		role: text('role', { enum: ['admin', 'member', 'caretaker'] })
			.notNull()
			.default('member'),
		isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
		createdAt: integer('created_at', { mode: 'timestamp' })
			.notNull()
			.default(sql`(unixepoch())`),
		lastLoginAt: integer('last_login_at', { mode: 'timestamp' }),
		theme: text('theme', { enum: ['light', 'dark', 'system'] })
			.notNull()
			.default('system'),
		locale: text('locale', { enum: ['en', 'it', 'de', 'es', 'fr', 'pt', 'zh-CN', 'cs'] })
			.notNull()
			.default('en'),
		email: text('email'),
		phone: text('phone'),
		oidcSubject: text('oidc_subject'),
		oidcIssuer: text('oidc_issuer'),
		reminderUndoSeconds: integer('reminder_undo_seconds'),
		timeFormat: text('time_format', { enum: TIME_FORMATS }),
		gettingStarted: text('getting_started', { enum: ['auto', 'dismissed', 'reopened'] })
			.notNull()
			.default('auto'),
		gettingStartedSeenAt: integer('getting_started_seen_at', { mode: 'timestamp' }),
		gettingStartedCompletedOn: text('getting_started_completed_on'),
		moodTrendDays: integer('mood_trend_days'),
		activityTimeWeeks: integer('activity_time_weeks'),
		activityTimeHidden: text('activity_time_hidden', { mode: 'json' }).$type<string[]>(),
		defaultRecurrenceUnit: text('default_recurrence_unit', {
			enum: ['day', 'week', 'month', 'year']
		}),
		notifyReminderEmail: integer('notify_reminder_email', { mode: 'boolean' })
			.notNull()
			.default(false),
		notifyShiftEmail: integer('notify_shift_email', { mode: 'boolean' }).notNull().default(false),
		notifyIncidentEmail: integer('notify_incident_email', { mode: 'boolean' })
			.notNull()
			.default(true),
		notifyCelebrationEmail: integer('notify_celebration_email', { mode: 'boolean' })
			.notNull()
			.default(false),
		// Admin-controlled switch for the token API. Enforced at token resolution,
		// so revoking disables every existing token immediately without deleting
		// them, and re-granting brings the user's tokens back intact.
		apiAccessEnabled: integer('api_access_enabled', { mode: 'boolean' }).notNull().default(true),
		// ntfy topic name on the site-configured server (env NTFY_URL). A
		// non-empty topic is the opt-in for push notifications; the user
		// receives all categories (reminders, shift alerts, celebrations)
		// within their role's visibility scope. Null = no pushes.
		ntfyTopic: text('ntfy_topic'),
		// Profile photo — mirrors the companion avatar columns.
		avatarPath: text('avatar_path'),
		avatarProvider: text('avatar_provider'),
		avatarStorageKey: text('avatar_storage_key'),
		// --- 2FA (TOTP) ---
		totpSecret: text('totp_secret'),
		totpEnabledAt: integer('totp_enabled_at', { mode: 'timestamp' }),
		totpLastStep: integer('totp_last_step')
	},
	(t) => [
		uniqueIndex('users_oidc_idx').on(t.oidcIssuer, t.oidcSubject),
		uniqueIndex('users_email_idx').on(t.email),
		uniqueIndex('users_calendar_feed_token_idx').on(t.calendarFeedToken)
	]
);

export const totpBackupCodes = sqliteTable('totp_backup_codes', {
	id: text('id').primaryKey(),
	userId: text('user_id')
		.notNull()
		.references(() => users.id, { onDelete: 'cascade' }),
	codeHash: text('code_hash').notNull(),
	usedAt: integer('used_at', { mode: 'timestamp' }),
	createdAt: integer('created_at', { mode: 'timestamp' })
		.notNull()
		.default(sql`(unixepoch())`)
});

export const appSettings = sqliteTable('app_settings', {
	id: text('id').primaryKey().default('singleton'),
	require2fa: text('require_2fa', { enum: ['off', 'admins', 'everyone'] })
		.notNull()
		.default('off'),
	// ISO 4217 code; stamped onto supply purchases at write time.
	currency: text('currency').notNull().default('USD'),
	updatedAt: integer('updated_at', { mode: 'timestamp' }),
	updatedBy: text('updated_by').references(() => users.id, { onDelete: 'set null' })
});

export const sessions = sqliteTable(
	'sessions',
	{
		id: text('id').primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		expiresAt: integer('expires_at', { mode: 'timestamp' }).notNull(),
		createdAt: integer('created_at', { mode: 'timestamp' })
			.notNull()
			.default(sql`(unixepoch())`),
		oidcIdTokenHint: text('oidc_id_token_hint')
	},
	(t) => [index('session_user_idx').on(t.userId)]
);

export const passwordResetTokens = sqliteTable(
	'password_reset_tokens',
	{
		// sha256 hex of the raw token — same storage pattern as sessions.id, so a
		// DB leak never exposes a usable token.
		id: text('id').primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		expiresAt: integer('expires_at', { mode: 'timestamp' }).notNull(),
		createdAt: integer('created_at', { mode: 'timestamp' })
			.notNull()
			.default(sql`(unixepoch())`)
	},
	(t) => [index('password_reset_user_idx').on(t.userId)]
);

// Notification outbox (issue #12). Detection (the scheduler's producers) and
// delivery (the drain) are decoupled through this table so a crash, restart,
// or SMTP outage never silently drops a notification. The unique dedupe key
// makes producers idempotent across overlapping scans and restarts.
export type OutboxPayload =
	| { kind: 'reminderDue'; reminderId: string; dueAtEpoch: number }
	| { kind: 'reminderUpcoming'; reminderId: string; dueAtEpoch: number; leadDays: number }
	| { kind: 'shiftStart'; shiftId: string; boundaryEpoch: number }
	| { kind: 'shiftEnd'; shiftId: string; boundaryEpoch: number }
	| { kind: 'celebration'; companionId: string; date: string }
	| { kind: 'incidentLogged'; incidentId: string }
	| { kind: 'incidentUpdated'; incidentId: string; updateId: string }
	| { kind: 'supplyRunOut'; supplyId: string; stockVersion: string; leadDays: number }
	| { kind: 'supplyLowStock'; supplyId: string; stockVersion: string }
	| { kind: 'supplyExpiry'; supplyId: string; expiresOn: string; leadDays: number };

export const notificationOutbox = sqliteTable(
	'notification_outbox',
	{
		id: text('id').primaryKey(),
		// reminder: 'reminder:{reminderId}:{dueAtEpochSeconds}:{userId}:{channel}'
		// heads-up: 'reminder:{reminderId}:{dueAtEpochSeconds}:lead{days}:{userId}:{channel}'
		// shift:    'shift:{shiftId}:{start|end}:{boundaryEpochSeconds}:{userId}:{channel}'
		// celebration: 'celebration:{companionId}:{YYYY-MM-DD}:{userId}:{channel}'
		// supply: 'supply:{supplyId}:runout:{stockVersion}:lead{days}:{userId}:{channel}',
		//         'supply:{supplyId}:low:{stockVersion}:{userId}:{channel}',
		//         'supply:{supplyId}:expiry:{YYYY-MM-DD}:lead{days}:{userId}:{channel}'
		// One row per occurrence per recipient per channel.
		dedupeKey: text('dedupe_key').notNull(),
		userId: text('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		channel: text('channel', { enum: ['email', 'ntfy', 'apprise'] }).notNull(),
		// Rendering happens at send time in the recipient's locale; the payload
		// carries ids only.
		payload: text('payload', { mode: 'json' }).$type<OutboxPayload>().notNull(),
		// queued -> claimed -> sent | skipped | failed; claimed rows orphaned by a
		// crash are reset to queued at boot. skipped = conditions no longer hold
		// (reminder completed, user opted out, shift already started) — not an error.
		status: text('status', { enum: ['queued', 'claimed', 'sent', 'skipped', 'failed'] })
			.notNull()
			.default('queued'),
		attempts: integer('attempts').notNull().default(0),
		createdAt: integer('created_at', { mode: 'timestamp' })
			.notNull()
			.default(sql`(unixepoch())`),
		sentAt: integer('sent_at', { mode: 'timestamp' })
	},
	(t) => [uniqueIndex('outbox_dedupe_idx').on(t.dedupeKey), index('outbox_status_idx').on(t.status)]
);

// companions

export const companions = sqliteTable(
	'companions',
	{
		id: text('id').primaryKey(),
		name: text('name').notNull(),
		species: text('species', { enum: SPECIES }).notNull().default('dog'),
		breed: text('breed'),
		dob: text('dob'),
		dobApproximate: integer('dob_approximate', { mode: 'boolean' }).notNull().default(false),
		homecomingDate: text('homecoming_date'),
		sex: text('sex', { enum: ['male', 'female', 'unknown'] }),
		weightUnit: text('weight_unit', { enum: WEIGHT_UNITS }).notNull().default('lbs'),
		microchip: text('microchip'),
		avatarPath: text('avatar_path'),
		avatarProvider: text('avatar_provider', { enum: ['local', 's3', 'immich'] })
			.notNull()
			.default('local'),
		avatarStorageKey: text('avatar_storage_key'),
		bio: text('bio'),
		feedingSchedule: text('feeding_schedule'),
		walkSchedule: text('walk_schedule'),
		medicationSchedule: text('medication_schedule'),
		emergencyContactName: text('emergency_contact_name'),
		emergencyContactPhone: text('emergency_contact_phone'),
		vetName: text('vet_name'),
		vetPhone: text('vet_phone'),
		vetClinic: text('vet_clinic'),
		// Deprecated (#310): migrated into a shared note and always NULL. Nothing
		// writes it; the API alias reads shared notes instead.
		notesForSitter: text('notes_for_sitter'),
		isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
		archivedAt: integer('archived_at', { mode: 'timestamp' }),
		archiveNote: text('archive_note'),
		createdAt: integer('created_at', { mode: 'timestamp' })
			.notNull()
			.default(sql`(unixepoch())`)
	},
	(t) => [index('companion_active_idx').on(t.isActive)]
);

// journal

export const journalEntries = sqliteTable(
	'journal_entries',
	{
		id: text('id').primaryKey(),
		companionId: text('companion_id')
			.notNull()
			.references(() => companions.id, { onDelete: 'cascade' }),
		date: text('date').notNull(),
		body: text('body').notNull().default(''),
		mood: text('mood', { enum: ['great', 'good', 'meh', 'off', 'sick'] }),
		createdAt: integer('created_at', { mode: 'timestamp' })
			.notNull()
			.default(sql`(unixepoch())`),
		updatedAt: integer('updated_at', { mode: 'timestamp' })
			.notNull()
			.default(sql`(unixepoch())`),
		loggedBy: text('logged_by').references(() => users.id, { onDelete: 'set null' }),
		updatedBy: text('updated_by').references(() => users.id, { onDelete: 'set null' })
	},
	(t) => ({
		uniquePerDay: uniqueIndex('journal_companion_date_idx').on(t.companionId, t.date)
	})
);

// Links a day's journal entry to health events on other days (#291), e.g. a
// follow-up weeks after a vet visit. Same companion is enforced in app code.
export const journalEntryHealthEvents = sqliteTable(
	'journal_entry_health_events',
	{
		entryId: text('entry_id')
			.notNull()
			.references(() => journalEntries.id, { onDelete: 'cascade' }),
		healthEventId: text('health_event_id')
			.notNull()
			.references(() => healthEvents.id, { onDelete: 'cascade' }),
		createdAt: integer('created_at', { mode: 'timestamp' })
			.notNull()
			.default(sql`(unixepoch())`)
	},
	(t) => [
		primaryKey({ columns: [t.entryId, t.healthEventId] }),
		index('journal_entry_health_event_idx').on(t.healthEventId)
	]
);

// health log
export const healthEvents = sqliteTable(
	'health_events',
	{
		id: text('id').primaryKey(),
		companionId: text('companion_id')
			.notNull()
			.references(() => companions.id, { onDelete: 'cascade' }),
		type: text('type', {
			enum: ['vet_visit', 'vaccination', 'medication', 'procedure', 'other', 'incident']
		}).notNull(),
		title: text('title').notNull(),
		notes: text('notes'),
		occurredAt: integer('occurred_at', { mode: 'timestamp' }).notNull(),
		vetName: text('vet_name'),
		vetClinic: text('vet_clinic'),
		// Incident-only (type = 'incident'): severity when logged, and when it ended.
		severity: text('severity', { enum: ['mild', 'moderate', 'severe'] }),
		resolvedAt: integer('resolved_at', { mode: 'timestamp' }),
		createdAt: integer('created_at', { mode: 'timestamp' })
			.notNull()
			.default(sql`(unixepoch())`),
		loggedBy: text('logged_by').references(() => users.id, { onDelete: 'set null' }),
		// The reminder this event was logged from ("Done & Log Event"), if any.
		reminderId: text('reminder_id').references(() => reminders.id, { onDelete: 'set null' })
	},
	(t) => ({
		companionIdx: index('health_companion_idx').on(t.companionId),
		typeIdx: index('health_type_idx').on(t.type),
		// NULLs are distinct in SQLite, so only non-null reminder ids collide.
		reminderUnique: uniqueIndex('health_event_reminder_uniq').on(t.reminderId)
	})
);

// Dated follow-ups on an incident (issue #282).
export const healthEventUpdates = sqliteTable(
	'health_event_updates',
	{
		id: text('id').primaryKey(),
		healthEventId: text('health_event_id')
			.notNull()
			.references(() => healthEvents.id, { onDelete: 'cascade' }),
		body: text('body').notNull(),
		severity: text('severity', { enum: ['mild', 'moderate', 'severe'] }),
		occurredAt: integer('occurred_at', { mode: 'timestamp' }).notNull(),
		createdAt: integer('created_at', { mode: 'timestamp' })
			.notNull()
			.default(sql`(unixepoch())`),
		loggedBy: text('logged_by').references(() => users.id, { onDelete: 'set null' })
	},
	(t) => [index('health_event_update_idx').on(t.healthEventId, t.occurredAt)]
);

// Links an incident to other health events (e.g. the vet visit about it).
// The server helper enforces same companion, incident_id is an incident and
// the linked event is not.
export const healthEventLinks = sqliteTable(
	'health_event_links',
	{
		incidentId: text('incident_id')
			.notNull()
			.references(() => healthEvents.id, { onDelete: 'cascade' }),
		healthEventId: text('health_event_id')
			.notNull()
			.references(() => healthEvents.id, { onDelete: 'cascade' }),
		createdAt: integer('created_at', { mode: 'timestamp' })
			.notNull()
			.default(sql`(unixepoch())`)
	},
	(t) => [
		primaryKey({ columns: [t.incidentId, t.healthEventId] }),
		index('health_event_link_event_idx').on(t.healthEventId),
		// Bare column names on purpose, as in media_one_parent.
		check('health_event_links_distinct', sql`incident_id <> health_event_id`)
	]
);

// companion documents (issue #95)

export const documents = sqliteTable(
	'documents',
	{
		id: text('id').primaryKey(),
		companionId: text('companion_id')
			.notNull()
			.references(() => companions.id, { onDelete: 'cascade' }),
		// Optional link to a health event of the SAME companion. App code
		// validates the companion match on every write (SQLite can't express
		// the composite constraint cleanly).
		healthEventId: text('health_event_id').references(() => healthEvents.id, {
			onDelete: 'set null'
		}),
		// `{documentId}.{ext}` — server-generated, never derived from the
		// uploaded filename. Used in /api/documents URLs.
		filename: text('filename').notNull(),
		provider: text('provider', { enum: ['local', 's3', 'paperless'] })
			.notNull()
			.default('local'),
		storageKey: text('storage_key').notNull(),
		title: text('title').notNull(),
		category: text('category', { enum: DOCUMENT_CATEGORIES }).notNull().default('other'),
		// User-set document date (receipt date), not upload date. YYYY-MM-DD.
		documentDate: text('document_date'),
		originalName: text('original_name'),
		mimeType: text('mime_type').notNull(),
		sizeBytes: integer('size_bytes'),
		createdAt: integer('created_at', { mode: 'timestamp' })
			.notNull()
			.default(sql`(unixepoch())`),
		uploadedBy: text('uploaded_by').references(() => users.id, { onDelete: 'set null' })
	},
	(t) => ({
		companionIdx: index('document_companion_idx').on(t.companionId),
		healthEventIdx: index('document_health_event_idx').on(t.healthEventId)
	})
);

// companion notes (issue #310)

export const notes = sqliteTable(
	'notes',
	{
		id: text('id').primaryKey(),
		companionId: text('companion_id')
			.notNull()
			.references(() => companions.id, { onDelete: 'cascade' }),
		title: text('title').notNull(),
		body: text('body').notNull().default(''),
		sharedWithCaretakers: integer('shared_with_caretakers', { mode: 'boolean' })
			.notNull()
			.default(false),
		pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
		createdAt: integer('created_at', { mode: 'timestamp' })
			.notNull()
			.default(sql`(unixepoch())`),
		updatedAt: integer('updated_at', { mode: 'timestamp' })
			.notNull()
			.default(sql`(unixepoch())`),
		loggedBy: text('logged_by').references(() => users.id, { onDelete: 'set null' }),
		updatedBy: text('updated_by').references(() => users.id, { onDelete: 'set null' })
	},
	(t) => [index('note_companion_list_idx').on(t.companionId, t.pinned, t.updatedAt)]
);

// One row per (note, tag). The tag vocabulary is SELECT DISTINCT tag, so a tag
// disappears on its own once no note uses it.
export const noteTags = sqliteTable(
	'note_tags',
	{
		noteId: text('note_id')
			.notNull()
			.references(() => notes.id, { onDelete: 'cascade' }),
		tag: text('tag').notNull()
	},
	(t) => [primaryKey({ columns: [t.noteId, t.tag] }), index('note_tag_idx').on(t.tag)]
);

// Photos and videos for every parent kind: journal entries, notes and (later)
// health events. Replaced journal_photos and note_media. Exactly one parent
// column is set (media_one_parent).
//
// A drizzle-kit rebuild of this table (any change it can't ALTER in place)
// drops the search_media_* triggers. Re-add them in the same migration; see
// drizzle/0035_media_table.sql.
export const media = sqliteTable(
	'media',
	{
		id: text('id').primaryKey(),
		entryId: text('entry_id').references(() => journalEntries.id, { onDelete: 'cascade' }),
		noteId: text('note_id').references(() => notes.id, { onDelete: 'cascade' }),
		healthEventId: text('health_event_id').references(() => healthEvents.id, {
			onDelete: 'cascade'
		}),
		// Incident update photo (null = incident overview). Outside media_one_parent:
		// health_event_id is the incident either way. Write helpers verify the update
		// belongs to that incident.
		updateId: text('update_id').references(() => healthEventUpdates.id, {
			onDelete: 'cascade'
		}),
		filename: text('filename').notNull(),
		provider: text('provider', { enum: ['local', 's3', 'immich'] })
			.notNull()
			.default('local'),
		storageKey: text('storage_key'),
		originalName: text('original_name'),
		mediaType: text('media_type', { enum: ['photo', 'video'] })
			.notNull()
			.default('photo'),
		mimeType: text('mime_type').notNull(),
		sizeBytes: integer('size_bytes').notNull(),
		caption: text('caption'),
		// Transcode lifecycle. 'ready' = playable as stored (the default for any
		// media that isn't queued for transcoding). 'processing' = enqueued,
		// awaiting the worker. 'claimed' = a worker has atomically taken the job
		// (crash-recovery marker). 'failed' = transcode gave up; UI falls back to a
		// download link. Only VIDEO_TRANSCODE=true ever produces non-'ready' values.
		status: text('status', { enum: ['ready', 'processing', 'claimed', 'failed'] })
			.notNull()
			.default('ready'),
		// Storage key of the kept source video (VIDEO_KEEP_ORIGINAL=true). Never
		// served to clients; retained for re-encode/backup only.
		originalKey: text('original_key'),
		// Storage key of the generated poster/thumbnail JPEG.
		posterKey: text('poster_key'),
		// Times the worker has attempted this job. Bounds retries so a poison
		// input can't be requeued forever on every boot.
		transcodeAttempts: integer('transcode_attempts').notNull().default(0),
		createdAt: integer('created_at', { mode: 'timestamp' })
			.notNull()
			.default(sql`(unixepoch())`),
		loggedBy: text('logged_by').references(() => users.id, { onDelete: 'set null' })
	},
	(t) => [
		index('media_entry_idx').on(t.entryId, t.createdAt),
		index('media_note_idx').on(t.noteId, t.createdAt),
		index('media_health_event_idx').on(t.healthEventId, t.createdAt),
		index('media_update_idx').on(t.updateId, t.createdAt),
		// The worker scans WHERE status = 'processing' ORDER BY created_at, id.
		index('media_status_idx').on(t.status, t.createdAt),
		// Bare column names on purpose: `${t.entryId}` renders as "media"."entry_id",
		// which breaks drizzle-kit's __new_media table rebuild.
		check(
			'media_one_parent',
			sql`(entry_id IS NOT NULL) + (note_id IS NOT NULL) + (health_event_id IS NOT NULL) = 1`
		)
	]
);

export const weightEntries = sqliteTable(
	'weight_entries',
	{
		id: text('id').primaryKey(),
		companionId: text('companion_id')
			.notNull()
			.references(() => companions.id, { onDelete: 'cascade' }),
		weight: real('weight').notNull(),
		unit: text('unit', { enum: WEIGHT_UNITS }).notNull(),
		recordedAt: integer('recorded_at', { mode: 'timestamp' }).notNull(),
		notes: text('notes'),
		createdAt: integer('created_at', { mode: 'timestamp' })
			.notNull()
			.default(sql`(unixepoch())`),
		loggedBy: text('logged_by').references(() => users.id, { onDelete: 'set null' })
	},
	(t) => ({
		companionIdx: index('weight_companion_idx').on(t.companionId)
	})
);

// daily log

// user-defined activities (e.g. "Scent work"); entries reference them via
// daily_events.custom_activity_id and quick_log_items.custom_activity_id
export const customActivities = sqliteTable(
	'custom_activities',
	{
		id: text('id').primaryKey(),
		name: text('name').notNull(),
		icon: text('icon'),
		instructions: text('instructions'),
		hasDuration: integer('has_duration', { mode: 'boolean' }).notNull().default(true),
		createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
		createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull(),
		archivedAt: integer('archived_at', { mode: 'timestamp' })
	},
	(t) => [
		uniqueIndex('custom_activities_name_active_idx')
			.on(sql`lower(${t.name})`)
			.where(sql`archived_at IS NULL`)
	]
);

// A drizzle-kit rebuild of this table (any change it can't ALTER in place)
// drops the search_daily_* triggers. Re-add them in the same migration; see
// drizzle/0021_search_index.sql. For that reason: no CHECK constraints here.
export const dailyEvents = sqliteTable(
	'daily_events',
	{
		id: text('id').primaryKey(),
		companionId: text('companion_id')
			.notNull()
			.references(() => companions.id, { onDelete: 'cascade' }),
		type: text('type', {
			enum: DAILY_EVENT_TYPES
		}).notNull(),
		notes: text('notes'),
		durationMinutes: integer('duration_minutes'),
		subtypes: text('subtypes', { mode: 'json' }).$type<string[]>(),
		loggedAt: integer('logged_at', { mode: 'timestamp' }).notNull(),
		createdAt: integer('created_at', { mode: 'timestamp' })
			.notNull()
			.default(sql`(unixepoch())`),
		loggedBy: text('logged_by').references(() => users.id, { onDelete: 'set null' }),
		eventGroupId: text('event_group_id'),
		customActivityId: text('custom_activity_id').references(() => customActivities.id, {
			onDelete: 'restrict'
		})
	},
	(t) => ({
		companionIdx: index('daily_companion_idx').on(t.companionId),
		loggedIdx: index('daily_logged_idx').on(t.loggedAt),
		groupIdx: index('daily_event_group_idx').on(t.eventGroupId)
	})
);

// reminders

export const reminders = sqliteTable(
	'reminders',
	{
		id: text('id').primaryKey(),
		companionId: text('companion_id')
			.notNull()
			.references(() => companions.id, { onDelete: 'cascade' }),
		title: text('title').notNull(),
		description: text('description'),
		type: text('type', {
			enum: ['vet', 'medication', 'vaccination', 'grooming', 'other']
		}).notNull(),
		dueAt: integer('due_at', { mode: 'timestamp' }).notNull(),
		isRecurring: integer('is_recurring', { mode: 'boolean' }).notNull().default(false),
		recurrenceUnit: text('recurrence_unit', { enum: ['day', 'week', 'month', 'year'] }),
		recurrenceInterval: integer('recurrence_interval'),
		recurrenceAnchor: text('recurrence_anchor', {
			enum: ['interval', 'day_of_week', 'day_of_month', 'day_of_year']
		}),
		recurrenceAnchorValue: integer('recurrence_anchor_value'),
		seriesId: text('series_id'),
		completedAt: integer('completed_at', { mode: 'timestamp' }),
		completedBy: text('completed_by').references(() => users.id, { onDelete: 'set null' }),
		outcome: text('outcome', { enum: ['completed', 'skipped'] }),
		createdAt: integer('created_at', { mode: 'timestamp' })
			.notNull()
			.default(sql`(unixepoch())`),
		loggedBy: text('logged_by').references(() => users.id, { onDelete: 'set null' }),
		notifyLeadDays: text('notify_lead_days'),
		leadArmedAt: integer('lead_armed_at', { mode: 'timestamp' }),
		medicationId: text('medication_id').references((): AnySQLiteColumn => medications.id, {
			onDelete: 'set null'
		})
	},
	(t) => ({
		medicationIdx: index('reminder_medication_idx').on(t.medicationId),
		companionIdx: index('reminder_companion_idx').on(t.companionId),
		dueIdx: index('reminder_due_idx').on(t.dueAt),
		seriesDueIdx: index('reminder_series_due_idx').on(t.seriesId, t.dueAt)
	})
);

// medications (issue #279). Frequency lives in linked reminders, not here.
//
// A drizzle-kit rebuild of this table drops the search_medication_* triggers.
// Re-add them in the same migration; see
// drizzle/0044_search_medications_supplies.sql.

export const medications = sqliteTable(
	'medications',
	{
		id: text('id').primaryKey(),
		companionId: text('companion_id')
			.notNull()
			.references(() => companions.id, { onDelete: 'cascade' }),
		name: text('name').notNull(),
		dose: text('dose'),
		instructions: text('instructions'),
		// Local dates, YYYY-MM-DD. Active while endedOn is null or >= today.
		startedOn: text('started_on').notNull(),
		endedOn: text('ended_on'),
		// Counted supply this medication draws from, and how many units one dose uses.
		supplyId: text('supply_id').references(() => supplies.id, { onDelete: 'set null' }),
		doseUnits: real('dose_units').notNull().default(1),
		createdAt: integer('created_at', { mode: 'timestamp' })
			.notNull()
			.default(sql`(unixepoch())`),
		loggedBy: text('logged_by').references(() => users.id, { onDelete: 'set null' })
	},
	(t) => ({
		companionEndedIdx: index('medication_companion_ended_idx').on(t.companionId, t.endedOn),
		supplyIdx: index('medication_supply_idx').on(t.supplyId)
	})
);

export const medicationDoses = sqliteTable(
	'medication_doses',
	{
		id: text('id').primaryKey(),
		medicationId: text('medication_id')
			.notNull()
			.references(() => medications.id, { onDelete: 'cascade' }),
		givenAt: integer('given_at', { mode: 'timestamp' }).notNull(),
		givenBy: text('given_by').references(() => users.id, { onDelete: 'set null' }),
		reminderId: text('reminder_id').references(() => reminders.id, { onDelete: 'set null' }),
		source: text('source', { enum: ['reminder', 'manual'] }).notNull(),
		note: text('note'),
		createdAt: integer('created_at', { mode: 'timestamp' })
			.notNull()
			.default(sql`(unixepoch())`)
	},
	(t) => ({
		medicationGivenIdx: index('medication_dose_given_idx').on(t.medicationId, t.givenAt),
		// NULLs are distinct in SQLite, so only non-null reminder ids collide.
		reminderUnique: uniqueIndex('medication_dose_reminder_uniq').on(t.reminderId)
	})
);

// supplies (issue #279): household stock tied to medications
//
// A drizzle-kit rebuild of supplies or supply_companions drops the
// search_supply_* triggers. Re-add them in the same migration; see
// drizzle/0044_search_medications_supplies.sql.

export const supplies = sqliteTable('supplies', {
	id: text('id').primaryKey(),
	name: text('name').notNull(),
	kind: text('kind', { enum: ['counted', 'duration'] }).notNull(),
	// Where its purchases count on the Spending page, past ones included.
	category: text('category', { enum: EXPENSE_CATEGORIES }).notNull().default('other'),
	// Counted only.
	unit: text('unit'),
	quantity: real('quantity'),
	lowStockAt: real('low_stock_at'),
	// Duration only; stockedOn is the start of the current stock window.
	lastsDays: integer('lasts_days'),
	stockedOn: text('stocked_on'),
	// Units bought in the current stock window; replayed from purchases.
	stockedUnits: integer('stocked_units').notNull().default(1),
	// Local dates, YYYY-MM-DD.
	expiresOn: text('expires_on'),
	alertsEnabled: integer('alerts_enabled', { mode: 'boolean' }).notNull().default(true),
	// Canonical lead lists, same format as reminders.notify_lead_days.
	runOutLeadDays: text('run_out_lead_days').default('7'),
	expiryLeadDays: text('expiry_lead_days').default('14'),
	// Fresh id on every purchase, correction and deletion of either; warnings dedupe on it.
	stockVersion: text('stock_version')
		.notNull()
		.default(sql`(lower(hex(randomblob(8))))`),
	// What was last warned about, so a still-true condition cannot refire after
	// outbox cleanup: "{stock_version}:{lead}", "{stock_version}", "{expires_on}:{lead}".
	runOutAlerted: text('run_out_alerted'),
	lowAlerted: text('low_alerted'),
	expiryAlerted: text('expiry_alerted'),
	notes: text('notes'),
	createdAt: integer('created_at', { mode: 'timestamp' })
		.notNull()
		.default(sql`(unixepoch())`),
	createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' })
});

export const supplyCompanions = sqliteTable(
	'supply_companions',
	{
		supplyId: text('supply_id')
			.notNull()
			.references(() => supplies.id, { onDelete: 'cascade' }),
		companionId: text('companion_id')
			.notNull()
			.references(() => companions.id, { onDelete: 'cascade' })
	},
	(t) => ({
		pk: primaryKey({ columns: [t.supplyId, t.companionId] }),
		companionIdx: index('supply_companion_companion_idx').on(t.companionId)
	})
);

export const supplyEvents = sqliteTable(
	'supply_events',
	{
		id: text('id').primaryKey(),
		supplyId: text('supply_id')
			.notNull()
			.references(() => supplies.id, { onDelete: 'cascade' }),
		type: text('type', { enum: ['purchase', 'use', 'correction'] }).notNull(),
		at: integer('at', { mode: 'timestamp' }).notNull(),
		// Delta actually applied to quantity after clamping at 0 (counted only).
		quantityDelta: real('quantity_delta'),
		// Duration purchases only: stacks on stock still left instead of resetting it.
		addsToStock: integer('adds_to_stock', { mode: 'boolean' }).notNull().default(false),
		doseId: text('dose_id').references(() => medicationDoses.id, { onDelete: 'set null' }),
		companionId: text('companion_id').references(() => companions.id, { onDelete: 'set null' }),
		// Minor units (cents) plus the ISO code copied from app settings at write time.
		costMinor: integer('cost_minor'),
		currency: text('currency'),
		documentId: text('document_id').references(() => documents.id, { onDelete: 'set null' }),
		note: text('note'),
		createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
		// Purchases only: the store, and its reference for the product.
		merchant: text('merchant'),
		productRef: text('product_ref')
	},
	(t) => ({
		supplyAtIdx: index('supply_event_supply_at_idx').on(t.supplyId, t.at),
		doseUnique: uniqueIndex('supply_event_dose_uniq').on(t.doseId)
	})
);

// The pets a purchase was for, recorded at purchase time so that linking a pet
// to the supply later doesn't change earlier totals.
// Deleting a pet cascades here: a shared purchase then costs the other pets
// more, and one for that pet alone is left without any, so repairPurchasePets
// would give it to whoever is linked. Only the demo reset deletes pets today;
// anything else that does must settle their costs first.
export const supplyPurchaseCompanions = sqliteTable(
	'supply_purchase_companions',
	{
		eventId: text('event_id')
			.notNull()
			.references(() => supplyEvents.id, { onDelete: 'cascade' }),
		companionId: text('companion_id')
			.notNull()
			.references(() => companions.id, { onDelete: 'cascade' })
	},
	(t) => ({
		pk: primaryKey({ columns: [t.eventId, t.companionId] }),
		companionIdx: index('supply_purchase_companion_companion_idx').on(t.companionId)
	})
);

// spending (issue #286): expenses that aren't supply purchases

export const expenses = sqliteTable(
	'expenses',
	{
		id: text('id').primaryKey(),
		title: text('title'),
		merchant: text('merchant'),
		// Local date, YYYY-MM-DD.
		spentOn: text('spent_on').notNull(),
		// ISO code copied from app settings at creation; editing keeps it.
		currency: text('currency').notNull(),
		documentId: text('document_id').references(() => documents.id, { onDelete: 'set null' }),
		healthEventId: text('health_event_id').references(() => healthEvents.id, {
			onDelete: 'set null'
		}),
		note: text('note'),
		createdAt: integer('created_at', { mode: 'timestamp' })
			.notNull()
			.default(sql`(unixepoch())`),
		createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' })
	},
	(t) => ({
		spentOnIdx: index('expense_spent_on_idx').on(t.spentOn),
		documentIdx: index('expense_document_idx').on(t.documentId),
		healthEventIdx: index('expense_health_event_idx').on(t.healthEventId)
	})
);

// An expense's total is the sum of its lines and is not stored.
export const expenseLines = sqliteTable(
	'expense_lines',
	{
		id: text('id').primaryKey(),
		expenseId: text('expense_id')
			.notNull()
			.references(() => expenses.id, { onDelete: 'cascade' }),
		category: text('category', { enum: EXPENSE_CATEGORIES }).notNull(),
		// Minor units (cents) of the expense's currency, above 0.
		amountMinor: integer('amount_minor').notNull(),
		position: integer('position').notNull()
	},
	(t) => ({
		categoryUnique: uniqueIndex('expense_line_category_uniq').on(t.expenseId, t.category),
		// Bare column name on purpose, as in media_one_parent.
		amountPositive: check('expense_line_amount_positive', sql`amount_minor > 0`)
	})
);

// Deleting a pet cascades here: a shared expense then costs the other pets more,
// and one for that pet alone is left without any, so no page lists it. Only the
// demo reset deletes pets today; anything else that does must settle their costs
// first.
export const expenseCompanions = sqliteTable(
	'expense_companions',
	{
		expenseId: text('expense_id')
			.notNull()
			.references(() => expenses.id, { onDelete: 'cascade' }),
		companionId: text('companion_id')
			.notNull()
			.references(() => companions.id, { onDelete: 'cascade' })
	},
	(t) => ({
		pk: primaryKey({ columns: [t.expenseId, t.companionId] }),
		companionIdx: index('expense_companion_companion_idx').on(t.companionId)
	})
);

// companion <-> caretaker assignments

export const companionCaretakers = sqliteTable(
	'companion_caretakers',
	{
		companionId: text('companion_id')
			.notNull()
			.references(() => companions.id, { onDelete: 'cascade' }),
		userId: text('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' })
	},
	(t) => ({
		pk: primaryKey({ columns: [t.companionId, t.userId] })
	})
);

// caretaker shifts

export const caretakerShifts = sqliteTable(
	'caretaker_shifts',
	{
		id: text('id').primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		startAt: integer('start_at', { mode: 'timestamp' }).notNull(),
		endAt: integer('end_at', { mode: 'timestamp' }).notNull(),
		notes: text('notes'),
		createdAt: integer('created_at', { mode: 'timestamp' })
			.notNull()
			.default(sql`(unixepoch())`)
	},
	(t) => ({
		userIdx: index('shift_user_idx').on(t.userId)
	})
);

// user-defined quick log buttons (issue #173)

export const quickLogs = sqliteTable(
	'quick_logs',
	{
		id: text('id').primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		// Button label shown in the UI, chosen by the owner (e.g. "Evening walk").
		name: text('name').notNull(),
		type: text('type', {
			enum: DAILY_EVENT_TYPES
		}).notNull(),
		durationMinutes: integer('duration_minutes'),
		subtypes: text('subtypes', { mode: 'json' }).$type<string[]>(),
		note: text('note'),
		sortOrder: integer('sort_order').notNull().default(0),
		isEnabled: integer('is_enabled', { mode: 'boolean' }).notNull().default(true),
		// Remembered "also log for" targets: JSON string[] of companion ids from the
		// last execution. Re-validated against permissions/archival on every read,
		// so stale ids are harmless. rememberAlso=false freezes the memory.
		rememberAlso: integer('remember_also', { mode: 'boolean' }).notNull().default(true),
		lastCompanionIds: text('last_companion_ids'),
		createdAt: integer('created_at', { mode: 'timestamp' })
			.notNull()
			.default(sql`(unixepoch())`)
	},
	(t) => ({
		userIdx: index('quick_log_user_idx').on(t.userId, t.sortOrder)
	})
);

// ordered items of a quick log: an activity or a medication dose

export const quickLogItems = sqliteTable(
	'quick_log_items',
	{
		id: text('id').primaryKey(),
		quickLogId: text('quick_log_id')
			.notNull()
			.references(() => quickLogs.id, { onDelete: 'cascade' }),
		position: integer('position').notNull(),
		kind: text('kind', { enum: ['activity', 'dose'] }).notNull(),
		type: text('type', { enum: DAILY_EVENT_TYPES }),
		subtypes: text('subtypes', { mode: 'json' }).$type<string[]>(),
		durationMinutes: integer('duration_minutes'),
		note: text('note'),
		medicationId: text('medication_id').references(() => medications.id, {
			onDelete: 'cascade'
		}),
		customActivityId: text('custom_activity_id').references(() => customActivities.id, {
			onDelete: 'restrict'
		})
	},
	(t) => ({
		logPositionIdx: index('quick_log_item_log_idx').on(t.quickLogId, t.position)
	})
);

// quick log <-> companion assignments

export const quickLogCompanions = sqliteTable(
	'quick_log_companions',
	{
		quickLogId: text('quick_log_id')
			.notNull()
			.references(() => quickLogs.id, { onDelete: 'cascade' }),
		companionId: text('companion_id')
			.notNull()
			.references(() => companions.id, { onDelete: 'cascade' })
	},
	(t) => ({
		pk: primaryKey({ columns: [t.quickLogId, t.companionId] })
	})
);

// personal access tokens for the headless logging API (issue #173)

export const apiTokens = sqliteTable(
	'api_tokens',
	{
		id: text('id').primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		name: text('name').notNull(),
		// sha256 hex of the raw token, same storage pattern as sessions.id, so a
		// DB leak never exposes a usable token.
		tokenHash: text('token_hash').notNull(),
		// 'full' tokens can read companion PII via GET /api/companions; 'write'
		// tokens are for log-only devices and get a minimal companion projection.
		scope: text('scope', { enum: ['full', 'write'] })
			.notNull()
			.default('full'),
		createdAt: integer('created_at', { mode: 'timestamp' })
			.notNull()
			.default(sql`(unixepoch())`),
		// Optional expiry; null = never expires. Enforced at resolution time.
		expiresAt: integer('expires_at', { mode: 'timestamp' }),
		lastUsedAt: integer('last_used_at', { mode: 'timestamp' })
	},
	(t) => ({
		hashIdx: uniqueIndex('api_token_hash_idx').on(t.tokenHash),
		userIdx: index('api_token_user_idx').on(t.userId)
	})
);

// Idempotency records for the write API: a device may send an Idempotency-Key
// header so a retried POST replays the first response instead of duplicating.
export const apiIdempotencyKeys = sqliteTable(
	'api_idempotency_keys',
	{
		id: text('id').primaryKey(),
		tokenId: text('token_id')
			.notNull()
			.references(() => apiTokens.id, { onDelete: 'cascade' }),
		endpoint: text('endpoint').notNull(),
		key: text('key').notNull(),
		// sha256 of the request body; a reused key with a different body is a 409.
		requestHash: text('request_hash').notNull(),
		responseJson: text('response_json').notNull(),
		status: integer('status').notNull(),
		createdAt: integer('created_at', { mode: 'timestamp' })
			.notNull()
			.default(sql`(unixepoch())`)
	},
	(t) => ({
		uniq: uniqueIndex('api_idem_token_endpoint_key_idx').on(t.tokenId, t.endpoint, t.key)
	})
);

// type exports

export type User = typeof users.$inferSelect;
export type TotpBackupCode = typeof totpBackupCodes.$inferSelect;
export type AppSettings = typeof appSettings.$inferSelect;
export type Session = typeof sessions.$inferSelect;
export type PasswordResetToken = typeof passwordResetTokens.$inferSelect;
export type NotificationOutboxRow = typeof notificationOutbox.$inferSelect;
export type Companion = typeof companions.$inferSelect;
export type JournalEntry = typeof journalEntries.$inferSelect;
export type HealthEvent = typeof healthEvents.$inferSelect;
export type JournalEntryHealthEvent = typeof journalEntryHealthEvents.$inferSelect;
export type Document = typeof documents.$inferSelect;
export type Note = typeof notes.$inferSelect;
export type NoteTag = typeof noteTags.$inferSelect;
export type Media = typeof media.$inferSelect;
export type WeightEntry = typeof weightEntries.$inferSelect;
export type DailyEvent = typeof dailyEvents.$inferSelect;
export type CustomActivity = typeof customActivities.$inferSelect;
export type Supply = typeof supplies.$inferSelect;
export type SupplyEvent = typeof supplyEvents.$inferSelect;
export type Reminder = typeof reminders.$inferSelect;
export type CompanionCaretaker = typeof companionCaretakers.$inferSelect;
export type CaretakerShift = typeof caretakerShifts.$inferSelect;
export type QuickLog = typeof quickLogs.$inferSelect;
export type QuickLogCompanion = typeof quickLogCompanions.$inferSelect;
export type ApiToken = typeof apiTokens.$inferSelect;

// relations

export const sessionsRelations = relations(sessions, ({ one }) => ({
	user: one(users, { fields: [sessions.userId], references: [users.id] })
}));

export const passwordResetTokensRelations = relations(passwordResetTokens, ({ one }) => ({
	user: one(users, { fields: [passwordResetTokens.userId], references: [users.id] })
}));

export const notificationOutboxRelations = relations(notificationOutbox, ({ one }) => ({
	user: one(users, { fields: [notificationOutbox.userId], references: [users.id] })
}));

export const usersRelations = relations(users, ({ many }) => ({
	sessions: many(sessions),
	passwordResetTokens: many(passwordResetTokens),
	notificationOutbox: many(notificationOutbox),
	totpBackupCodes: many(totpBackupCodes),
	companionCaretakers: many(companionCaretakers),
	shifts: many(caretakerShifts),
	loggedJournalEntries: many(journalEntries, { relationName: 'journalLogger' }),
	updatedJournalEntries: many(journalEntries, { relationName: 'journalUpdater' }),
	loggedMedia: many(media),
	loggedDailyEvents: many(dailyEvents),
	loggedHealthEvents: many(healthEvents),
	loggedWeightEntries: many(weightEntries),
	loggedReminders: many(reminders, { relationName: 'reminderLogger' }),
	completedReminders: many(reminders, { relationName: 'reminderCompleter' }),
	quickLogs: many(quickLogs),
	apiTokens: many(apiTokens),
	loggedNotes: many(notes, { relationName: 'noteLogger' }),
	updatedNotes: many(notes, { relationName: 'noteUpdater' })
}));

export const totpBackupCodesRelations = relations(totpBackupCodes, ({ one }) => ({
	user: one(users, { fields: [totpBackupCodes.userId], references: [users.id] })
}));

export const companionCaretakersRelations = relations(companionCaretakers, ({ one }) => ({
	companion: one(companions, {
		fields: [companionCaretakers.companionId],
		references: [companions.id]
	}),
	user: one(users, { fields: [companionCaretakers.userId], references: [users.id] })
}));

export const caretakerShiftsRelations = relations(caretakerShifts, ({ one }) => ({
	user: one(users, { fields: [caretakerShifts.userId], references: [users.id] })
}));

export const quickLogsRelations = relations(quickLogs, ({ one, many }) => ({
	owner: one(users, { fields: [quickLogs.userId], references: [users.id] }),
	companions: many(quickLogCompanions),
	items: many(quickLogItems)
}));

export const quickLogItemsRelations = relations(quickLogItems, ({ one }) => ({
	quickLog: one(quickLogs, { fields: [quickLogItems.quickLogId], references: [quickLogs.id] }),
	medication: one(medications, {
		fields: [quickLogItems.medicationId],
		references: [medications.id]
	}),
	customActivity: one(customActivities, {
		fields: [quickLogItems.customActivityId],
		references: [customActivities.id]
	})
}));

export const quickLogCompanionsRelations = relations(quickLogCompanions, ({ one }) => ({
	quickLog: one(quickLogs, {
		fields: [quickLogCompanions.quickLogId],
		references: [quickLogs.id]
	}),
	companion: one(companions, {
		fields: [quickLogCompanions.companionId],
		references: [companions.id]
	})
}));

export const apiTokensRelations = relations(apiTokens, ({ one }) => ({
	user: one(users, { fields: [apiTokens.userId], references: [users.id] })
}));

export const journalEntriesRelations = relations(journalEntries, ({ one, many }) => ({
	logger: one(users, {
		fields: [journalEntries.loggedBy],
		references: [users.id],
		relationName: 'journalLogger'
	}),
	updater: one(users, {
		fields: [journalEntries.updatedBy],
		references: [users.id],
		relationName: 'journalUpdater'
	}),
	photos: many(media),
	healthEventLinks: many(journalEntryHealthEvents)
}));

export const dailyEventsRelations = relations(dailyEvents, ({ one }) => ({
	logger: one(users, { fields: [dailyEvents.loggedBy], references: [users.id] }),
	customActivity: one(customActivities, {
		fields: [dailyEvents.customActivityId],
		references: [customActivities.id]
	})
}));

export const customActivitiesRelations = relations(customActivities, ({ many }) => ({
	dailyEvents: many(dailyEvents)
}));

export const healthEventsRelations = relations(healthEvents, ({ one, many }) => ({
	logger: one(users, { fields: [healthEvents.loggedBy], references: [users.id] }),
	documents: many(documents),
	media: many(media),
	journalLinks: many(journalEntryHealthEvents),
	updates: many(healthEventUpdates),
	incidentLinks: many(healthEventLinks, { relationName: 'incidentLinks' }),
	eventLinks: many(healthEventLinks, { relationName: 'eventLinks' })
}));

export const healthEventUpdatesRelations = relations(healthEventUpdates, ({ one, many }) => ({
	healthEvent: one(healthEvents, {
		fields: [healthEventUpdates.healthEventId],
		references: [healthEvents.id]
	}),
	logger: one(users, { fields: [healthEventUpdates.loggedBy], references: [users.id] }),
	media: many(media)
}));

export const healthEventLinksRelations = relations(healthEventLinks, ({ one }) => ({
	incident: one(healthEvents, {
		fields: [healthEventLinks.incidentId],
		references: [healthEvents.id],
		relationName: 'incidentLinks'
	}),
	event: one(healthEvents, {
		fields: [healthEventLinks.healthEventId],
		references: [healthEvents.id],
		relationName: 'eventLinks'
	})
}));

export const journalEntryHealthEventsRelations = relations(journalEntryHealthEvents, ({ one }) => ({
	entry: one(journalEntries, {
		fields: [journalEntryHealthEvents.entryId],
		references: [journalEntries.id]
	}),
	healthEvent: one(healthEvents, {
		fields: [journalEntryHealthEvents.healthEventId],
		references: [healthEvents.id]
	})
}));

export const documentsRelations = relations(documents, ({ one }) => ({
	companion: one(companions, { fields: [documents.companionId], references: [companions.id] }),
	healthEvent: one(healthEvents, {
		fields: [documents.healthEventId],
		references: [healthEvents.id]
	}),
	uploader: one(users, { fields: [documents.uploadedBy], references: [users.id] })
}));

export const notesRelations = relations(notes, ({ one, many }) => ({
	companion: one(companions, { fields: [notes.companionId], references: [companions.id] }),
	tags: many(noteTags),
	media: many(media),
	logger: one(users, {
		fields: [notes.loggedBy],
		references: [users.id],
		relationName: 'noteLogger'
	}),
	updater: one(users, {
		fields: [notes.updatedBy],
		references: [users.id],
		relationName: 'noteUpdater'
	})
}));

export const mediaRelations = relations(media, ({ one }) => ({
	entry: one(journalEntries, { fields: [media.entryId], references: [journalEntries.id] }),
	note: one(notes, { fields: [media.noteId], references: [notes.id] }),
	healthEvent: one(healthEvents, { fields: [media.healthEventId], references: [healthEvents.id] }),
	update: one(healthEventUpdates, {
		fields: [media.updateId],
		references: [healthEventUpdates.id]
	}),
	logger: one(users, { fields: [media.loggedBy], references: [users.id] })
}));

export const noteTagsRelations = relations(noteTags, ({ one }) => ({
	note: one(notes, { fields: [noteTags.noteId], references: [notes.id] })
}));

export const weightEntriesRelations = relations(weightEntries, ({ one }) => ({
	logger: one(users, { fields: [weightEntries.loggedBy], references: [users.id] })
}));

export const suppliesRelations = relations(supplies, ({ many }) => ({
	companions: many(supplyCompanions),
	events: many(supplyEvents),
	medications: many(medications)
}));

export const supplyCompanionsRelations = relations(supplyCompanions, ({ one }) => ({
	supply: one(supplies, { fields: [supplyCompanions.supplyId], references: [supplies.id] }),
	companion: one(companions, {
		fields: [supplyCompanions.companionId],
		references: [companions.id]
	})
}));

export const supplyEventsRelations = relations(supplyEvents, ({ one, many }) => ({
	supply: one(supplies, { fields: [supplyEvents.supplyId], references: [supplies.id] }),
	companion: one(companions, { fields: [supplyEvents.companionId], references: [companions.id] }),
	purchaseCompanions: many(supplyPurchaseCompanions)
}));

export const supplyPurchaseCompanionsRelations = relations(supplyPurchaseCompanions, ({ one }) => ({
	event: one(supplyEvents, {
		fields: [supplyPurchaseCompanions.eventId],
		references: [supplyEvents.id]
	}),
	companion: one(companions, {
		fields: [supplyPurchaseCompanions.companionId],
		references: [companions.id]
	})
}));

export const expensesRelations = relations(expenses, ({ one, many }) => ({
	lines: many(expenseLines),
	companions: many(expenseCompanions),
	document: one(documents, { fields: [expenses.documentId], references: [documents.id] }),
	healthEvent: one(healthEvents, {
		fields: [expenses.healthEventId],
		references: [healthEvents.id]
	}),
	creator: one(users, { fields: [expenses.createdBy], references: [users.id] })
}));

export const expenseLinesRelations = relations(expenseLines, ({ one }) => ({
	expense: one(expenses, { fields: [expenseLines.expenseId], references: [expenses.id] })
}));

export const expenseCompanionsRelations = relations(expenseCompanions, ({ one }) => ({
	expense: one(expenses, { fields: [expenseCompanions.expenseId], references: [expenses.id] }),
	companion: one(companions, {
		fields: [expenseCompanions.companionId],
		references: [companions.id]
	})
}));

export const medicationsRelations = relations(medications, ({ one, many }) => ({
	supply: one(supplies, { fields: [medications.supplyId], references: [supplies.id] }),
	logger: one(users, { fields: [medications.loggedBy], references: [users.id] }),
	doses: many(medicationDoses),
	reminders: many(reminders)
}));

export const medicationDosesRelations = relations(medicationDoses, ({ one }) => ({
	medication: one(medications, {
		fields: [medicationDoses.medicationId],
		references: [medications.id]
	}),
	giver: one(users, { fields: [medicationDoses.givenBy], references: [users.id] })
}));

export const remindersRelations = relations(reminders, ({ one }) => ({
	medication: one(medications, {
		fields: [reminders.medicationId],
		references: [medications.id]
	}),
	logger: one(users, {
		fields: [reminders.loggedBy],
		references: [users.id],
		relationName: 'reminderLogger'
	}),
	completer: one(users, {
		fields: [reminders.completedBy],
		references: [users.id],
		relationName: 'reminderCompleter'
	})
}));
