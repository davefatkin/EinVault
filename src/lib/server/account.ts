import { fail } from '@sveltejs/kit';
import { db, schema } from '#lib/server/db/index.js';
import { eq } from 'drizzle-orm';
import bcrypt from 'bcryptjs';
import {
	invalidateAllUserSessions,
	generateSessionToken,
	createSession,
	SESSION_COOKIE_NAME,
	makeSessionCookieOptions
} from '#lib/server/auth/session.js';
import { isSecureRequest } from '#lib/server/auth/index.js';
import type { Cookies } from '@sveltejs/kit';
import { t } from '#lib/i18n/index.js';
import { parseTimeFormat } from '#lib/timeFormat.js';
import type { Locale } from '#lib/i18n/index.js';
import {
	REMINDER_UNDO_PRESETS,
	REMINDER_UNDO_DEFAULT_SENTINEL,
	REMINDER_UNDO_SECONDS_DEFAULT
} from '#lib/server/env.js';
import { parseRecurrenceUnit, EMAIL_RE, type UserRole } from '#lib/server/validation.js';
import { NTFY_TOPIC_RE, isNtfyEnabled, sendNtfy } from '#lib/server/notify/ntfy.js';
import { isMailEnabled, sendMail } from '#lib/server/mail/index.js';
import { buildTestEmail } from '#lib/server/mail/templates.js';
import { isMoodTrendRange } from '#lib/moodTrend.js';
import {
	ACTIVITY_TIME_HIDDEN_MAX,
	ACTIVITY_TIME_KEY_RE,
	parseActivityTimeRange
} from '#lib/activityTime.js';

export async function handleAccountUpdate(
	userId: string,
	request: Request,
	cookies: Cookies,
	locale: Locale
) {
	const data = await request.formData();
	const displayName = String(data.get('displayName') ?? '').trim();
	const username = String(data.get('username') ?? '')
		.trim()
		.toLowerCase();
	const email =
		String(data.get('email') ?? '')
			.trim()
			.toLowerCase() || null;
	const phone = String(data.get('phone') ?? '').trim() || null;
	const currentPassword = String(data.get('currentPassword') ?? '');
	const newPassword = String(data.get('newPassword') ?? '');
	const confirmPassword = String(data.get('confirmPassword') ?? '');

	if (!displayName || !username) {
		return fail(400, { accountError: t(locale, 'error.displayNameAndUsernameRequired') });
	}
	if (!/^[a-z0-9_-]+$/.test(username)) {
		return fail(400, {
			accountError: t(locale, 'error.invalidUsernameFormat')
		});
	}

	const existing = await db.query.users.findFirst({
		where: eq(schema.users.username, username)
	});
	if (existing && existing.id !== userId) {
		return fail(400, { accountError: t(locale, 'error.usernameAlreadyTakenAccount') });
	}

	if (email) {
		if (!EMAIL_RE.test(email)) {
			return fail(400, { accountError: t(locale, 'error.emailInvalid') });
		}
		const emailConflict = await db.query.users.findFirst({
			where: eq(schema.users.email, email)
		});
		if (emailConflict && emailConflict.id !== userId) {
			return fail(400, { accountError: t(locale, 'error.emailAlreadyTaken') });
		}
	}

	const updates: Partial<typeof schema.users.$inferInsert> = {
		displayName,
		username,
		email,
		phone
	};

	if (currentPassword) {
		const user = await db.query.users.findFirst({ where: eq(schema.users.id, userId) });
		if (!user?.passwordHash) {
			return fail(400, { accountError: t(locale, 'error.noPasswordSet') });
		}
		const valid = await bcrypt.compare(currentPassword, user.passwordHash);
		if (!valid) {
			return fail(400, { accountError: t(locale, 'error.currentPasswordIncorrect') });
		}
		if (!newPassword) {
			return fail(400, { accountError: t(locale, 'error.newPasswordRequired') });
		}
		if (newPassword.length < 8) {
			return fail(400, { accountError: t(locale, 'error.newPasswordTooShort') });
		}
		if (newPassword.length > 128) {
			return fail(400, { accountError: t(locale, 'error.passwordTooLong') });
		}
		if (newPassword !== confirmPassword) {
			return fail(400, { accountError: t(locale, 'error.passwordsMismatch') });
		}
		updates.passwordHash = await bcrypt.hash(newPassword, 12);
	}

	try {
		await db.update(schema.users).set(updates).where(eq(schema.users.id, userId));
	} catch (err) {
		if (
			err instanceof Error &&
			(err as Error & { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE' &&
			err.message.includes('users.email')
		) {
			return fail(400, { accountError: t(locale, 'error.emailAlreadyTaken') });
		}
		throw err;
	}

	if (updates.passwordHash) {
		await invalidateAllUserSessions(userId);
		const token = generateSessionToken();
		const session = await createSession(token, userId);
		cookies.set(
			SESSION_COOKIE_NAME,
			token,
			makeSessionCookieOptions(session.expiresAt, isSecureRequest(request))
		);
	}

	return { accountSuccess: true };
}

export async function handleTimeFormatUpdate(userId: string, request: Request, locale: Locale) {
	const data = await request.formData();
	const value = parseTimeFormat(data.get('timeFormat') ?? '');
	if (value === undefined) {
		return fail(400, { timeFormatError: t(locale, 'error.invalidTimeFormat') });
	}

	await db.update(schema.users).set({ timeFormat: value }).where(eq(schema.users.id, userId));

	return { timeFormatSuccess: true };
}

export async function handleReminderUndoUpdate(userId: string, request: Request, locale: Locale) {
	const data = await request.formData();
	const raw = String(data.get('reminderUndoSeconds') ?? '');

	let value: number | null;
	if (raw === '' || raw === REMINDER_UNDO_DEFAULT_SENTINEL) {
		value = null;
	} else {
		const n = Number(raw);
		// Accept any preset OR the env-resolved site default. The dropdown
		// merges the env default into the list, so a non-preset env value
		// must round-trip through this validator.
		const allowed = REMINDER_UNDO_PRESETS.includes(n) || n === REMINDER_UNDO_SECONDS_DEFAULT;
		if (!Number.isInteger(n) || !allowed) {
			return fail(400, { reminderUndoError: t(locale, 'error.invalidReminderUndo') });
		}
		value = n;
	}

	await db
		.update(schema.users)
		.set({ reminderUndoSeconds: value })
		.where(eq(schema.users.id, userId));

	return { reminderUndoSuccess: true };
}

export async function handleMoodTrendDaysUpdate(
	user: { id: string; role: string },
	request: Request,
	locale: Locale
) {
	if (user.role === 'caretaker') return fail(403, { error: t(locale, 'error.forbidden') });

	const data = await request.formData();
	const days = Number(data.get('days'));
	if (!isMoodTrendRange(days)) {
		return fail(400, { error: t(locale, 'error.invalidMoodTrendRange') });
	}

	await db.update(schema.users).set({ moodTrendDays: days }).where(eq(schema.users.id, user.id));

	return { moodTrendSuccess: true as const };
}

export async function handleActivityTimeWeeksUpdate(
	user: { id: string; role: string },
	request: Request,
	locale: Locale
) {
	if (user.role === 'caretaker') return fail(403, { error: t(locale, 'error.forbidden') });

	const data = await request.formData();
	const weeks = parseActivityTimeRange(data.get('weeks'));
	if (weeks === null) {
		return fail(400, { error: t(locale, 'error.invalidActivityTimeRange') });
	}

	await db
		.update(schema.users)
		.set({ activityTimeWeeks: weeks })
		.where(eq(schema.users.id, user.id));

	return { activityTimeSuccess: true as const };
}

/** Saves the activity time card's hidden series keys (repeated `hidden` field). */
export async function handleActivityTimeHiddenUpdate(
	user: { id: string; role: string },
	request: Request,
	locale: Locale
) {
	if (user.role === 'caretaker') return fail(403, { error: t(locale, 'error.forbidden') });

	const data = await request.formData();
	const raw = data.getAll('hidden');
	const valid = raw.every(
		(v): v is string => typeof v === 'string' && ACTIVITY_TIME_KEY_RE.test(v)
	);
	if (!valid) {
		return fail(400, { error: t(locale, 'error.invalidActivityTimeHidden') });
	}
	const hidden = [...new Set(raw as string[])].slice(0, ACTIVITY_TIME_HIDDEN_MAX);

	await db
		.update(schema.users)
		.set({ activityTimeHidden: hidden })
		.where(eq(schema.users.id, user.id));

	return { activityTimeSuccess: true as const };
}

export async function handleDefaultRecurrenceUpdate(
	userId: string,
	request: Request,
	locale: Locale
) {
	const data = await request.formData();
	const raw = String(data.get('defaultRecurrenceUnit') ?? '');

	let value: 'day' | 'week' | 'month' | 'year' | null;
	if (raw === '' || raw === 'system') {
		value = null;
	} else {
		const parsed = parseRecurrenceUnit(raw);
		if (!parsed) {
			return fail(400, { defaultRecurrenceError: t(locale, 'error.invalidDefaultRecurrence') });
		}
		value = parsed;
	}

	await db
		.update(schema.users)
		.set({ defaultRecurrenceUnit: value })
		.where(eq(schema.users.id, userId));

	return { defaultRecurrenceSuccess: true };
}

export async function handleNotificationsUpdate(
	userId: string,
	role: UserRole,
	request: Request,
	locale: Locale
) {
	const data = await request.formData();
	const notifyReminderEmail = data.get('notifyReminderEmail') === 'on';
	const notifyShiftEmail = data.get('notifyShiftEmail') === 'on';
	const notifyCelebrationEmail = data.get('notifyCelebrationEmail') === 'on';
	const notifyIncidentEmail = data.get('notifyIncidentEmail') === 'on';
	const rawTopic = String(data.get('ntfyTopic') ?? '').trim();
	const ntfyTopic = rawTopic || null;

	if (ntfyTopic && !NTFY_TOPIC_RE.test(ntfyTopic)) {
		return fail(400, { notificationsError: t(locale, 'error.invalidNtfyTopic') });
	}

	await db
		.update(schema.users)
		// Caretakers have no celebrations or incident toggle; never touch their stored values.
		.set({
			notifyReminderEmail,
			notifyShiftEmail,
			ntfyTopic,
			...(role !== 'caretaker' && { notifyCelebrationEmail, notifyIncidentEmail })
		})
		.where(eq(schema.users.id, userId));

	return { notificationsSuccess: true };
}

// Test sends are immediate (not via the outbox) so the user gets instant
// feedback. Light per-user cooldown to keep a stuck double-click from
// hammering SMTP or ntfy. Only successful sends stamp the cooldown: a user
// debugging a broken config gets to retry immediately. In-process state,
// single-instance assumption.
const TEST_COOLDOWN_MS = 10 * 1000;
const lastTestAt = new Map<string, number>();

function testOnCooldown(key: string): boolean {
	return Date.now() - (lastTestAt.get(key) ?? 0) < TEST_COOLDOWN_MS;
}

function stampTestCooldown(key: string): void {
	lastTestAt.set(key, Date.now());
}

export async function handleTestEmail(
	user: { id: string; displayName: string; email: string | null; locale: Locale },
	locale: Locale
) {
	if (!isMailEnabled() || !user.email) {
		return fail(400, {
			notificationsTestError: t(locale, 'page.settings.testFailed', {
				error: 'email unavailable'
			})
		});
	}
	if (testOnCooldown(`${user.id}:email`)) {
		return fail(429, { notificationsTestError: t(locale, 'error.testCooldown') });
	}
	try {
		await sendMail(
			buildTestEmail(user.locale, { displayName: user.displayName, email: user.email })
		);
	} catch (err) {
		// Full detail to the server log only. nodemailer messages can embed the
		// SMTP host:port; surface just the error-code class (EAUTH, ECONNECTION,
		// ...) to the client, which is host-free and still useful for debugging.
		console.error(`[mail] test email for user ${user.id} failed:`, err);
		const code = (err as { code?: string } | null)?.code ?? 'send failed';
		return fail(502, {
			notificationsTestError: t(locale, 'page.settings.testFailed', { error: code })
		});
	}
	stampTestCooldown(`${user.id}:email`);
	return { notificationsTestSuccess: true };
}

export async function handleTestNtfy(
	user: { id: string; displayName: string; ntfyTopic: string | null; locale: Locale },
	locale: Locale
) {
	// locals.user is selected fresh per request, same trust as email above.
	if (!isNtfyEnabled() || !user.ntfyTopic) {
		return fail(400, {
			notificationsTestError: t(locale, 'page.settings.testFailed', {
				error: 'ntfy unavailable'
			})
		});
	}
	if (testOnCooldown(`${user.id}:ntfy`)) {
		return fail(429, { notificationsTestError: t(locale, 'error.testCooldown') });
	}
	try {
		await sendNtfy(user.ntfyTopic, {
			title: t(user.locale, 'email.test.subject'),
			message: t(user.locale, 'email.test.body')
		});
	} catch (err) {
		// sendNtfy errors are host-free (HTTP status, or undici's opaque "fetch
		// failed"); safe to surface, but log full detail server-side too.
		console.error(`[ntfy] test push for user ${user.id} failed:`, err);
		const msg = err instanceof Error ? err.message : String(err);
		return fail(502, {
			notificationsTestError: t(locale, 'page.settings.testFailed', { error: msg })
		});
	}
	stampTestCooldown(`${user.id}:ntfy`);
	return { notificationsTestSuccess: true };
}

export async function handleGettingStartedPref(
	user: { id: string; role: string },
	pref: 'dismissed' | 'reopened',
	locale: Locale
) {
	if (user.role === 'caretaker') return fail(403, { error: t(locale, 'error.forbidden') });
	await db.update(schema.users).set({ gettingStarted: pref }).where(eq(schema.users.id, user.id));
	return { gettingStartedSuccess: true };
}
