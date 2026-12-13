import type { RequestEvent } from '@sveltejs/kit';
import type { GettingStartedPref } from '#lib/gettingStarted.js';
import type { Locale } from '#lib/i18n/index.js';
import {
	validateSessionToken,
	SESSION_COOKIE_NAME,
	makeSessionCookieOptions,
	makeBlankCookieOptions
} from './session';

export function isSecureRequest(request: Request): boolean {
	const proto = request.headers.get('x-forwarded-proto');
	if (proto) return proto === 'https';
	return new URL(request.url).protocol === 'https:';
}

export async function validateAuth(event: RequestEvent, { refreshCookie = true } = {}) {
	const token = event.cookies.get(SESSION_COOKIE_NAME);
	if (!token) return { session: null, user: null };

	const result = await validateSessionToken(token);
	if (!result) {
		if (refreshCookie)
			event.cookies.set(
				SESSION_COOKIE_NAME,
				'',
				makeBlankCookieOptions(isSecureRequest(event.request))
			);
		return { session: null, user: null };
	}

	const { session, user } = result;
	if (refreshCookie) {
		const secure = isSecureRequest(event.request);
		event.cookies.set(
			SESSION_COOKIE_NAME,
			token,
			makeSessionCookieOptions(session.expiresAt, secure)
		);
	}

	return {
		session: { id: session.id, userId: session.userId, fresh: false, expiresAt: session.expiresAt },
		user: {
			id: user.id,
			username: user.username,
			displayName: user.displayName,
			role: user.role as 'admin' | 'member' | 'caretaker',
			isActive: user.isActive,
			theme: (user.theme ?? 'system') as 'light' | 'dark' | 'system',
			locale: (user.locale ?? 'en') as Locale,
			email: user.email ?? null,
			phone: user.phone ?? null,
			reminderUndoSeconds: user.reminderUndoSeconds ?? null,
			timeFormat: user.timeFormat ?? null,
			gettingStarted: (user.gettingStarted ?? 'auto') as GettingStartedPref,
			gettingStartedSeenAt: user.gettingStartedSeenAt ?? null,
			gettingStartedCompletedOn: user.gettingStartedCompletedOn ?? null,
			moodTrendDays: user.moodTrendDays ?? null,
			activityTimeWeeks: user.activityTimeWeeks ?? null,
			activityTimeHidden: user.activityTimeHidden ?? null,
			defaultRecurrenceUnit: user.defaultRecurrenceUnit ?? null,
			notifyReminderEmail: user.notifyReminderEmail ?? false,
			notifyShiftEmail: user.notifyShiftEmail ?? false,
			notifyCelebrationEmail: user.notifyCelebrationEmail ?? false,
			notifyIncidentEmail: user.notifyIncidentEmail ?? true,
			ntfyTopic: user.ntfyTopic ?? null,
			avatarPath: user.avatarPath ?? null,
			totpEnabled: user.totpEnabledAt != null,
			isOidc: user.oidcSubject != null,
			apiAccessEnabled: user.apiAccessEnabled ?? true
		}
	};
}
