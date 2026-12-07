import { redirect } from '@sveltejs/kit';
import { sequence, type Handle } from '@sveltejs/kit/hooks';
import { validateAuth, isSecureRequest } from '#lib/server/auth/index.js';
import * as env from '$app/env/private';
import { t, resolveLocale, parseAcceptLanguage } from '#lib/i18n/index.js';
import { logOidcBootStatus } from '#lib/server/auth/oidc.js';
import {
	S3_CONFIG,
	DEMO_MODE,
	logImmichBootStatus,
	logPaperlessBootStatus,
	logStorageBootStatus,
	logDeprecatedEnvWarnings,
	logVideoTranscodeBootStatus,
	logSmtpBootStatus,
	logNtfyBootStatus,
	logTwoFactorBootStatus,
	logDemoBootStatus
} from '#lib/server/env.js';
import { isDemoBlockedRequest, demoReturnPath } from '#lib/server/demo.js';
import { DATA_DIR } from '#lib/server/paths.js';
import { recoverAndStart } from '#lib/server/video/worker.js';
import { startNotifyScheduler } from '#lib/server/notify/scheduler.js';
import { startMedicationSweep } from '#lib/server/medications.js';
import { getAppSettings } from '#lib/server/app-settings.js';
import { requiresTwoFactor } from '#lib/server/auth/two-factor.js';
import { routeGroupDecision, routeGroupReadAction } from '#lib/server/auth/route-guard.js';

logOidcBootStatus();
logStorageBootStatus();
logImmichBootStatus();
logPaperlessBootStatus();
logDeprecatedEnvWarnings();
logVideoTranscodeBootStatus();
logSmtpBootStatus();
logNtfyBootStatus();
logDemoBootStatus();
logTwoFactorBootStatus();

// Resume any transcode jobs interrupted by a restart and drain the queue. No-op
// unless VIDEO_TRANSCODE is enabled and ffmpeg is present. Fire and forget.
recoverAndStart();
startNotifyScheduler();
// Ended medications keep no open reminders, with or without notifications set up.
startMedicationSweep();

if (DEMO_MODE) {
	Promise.all([import('./lib/server/db'), import('./lib/server/db/demo-seed')])
		.then(([{ db }, { ensureDemoUsers, refreshDemoContent, startDemoRefreshScheduler }]) => {
			return ensureDemoUsers(db).then(() => {
				refreshDemoContent(db, DEMO_MODE, DATA_DIR);
				startDemoRefreshScheduler(db, DEMO_MODE, DATA_DIR);
			});
		})
		.catch((err) => console.error('[demo] boot setup failed:', err));
}

// When S3 storage is configured, /api/photos and /api/avatars 302 to the S3
// host. CSP is enforced on the final navigation target after redirects, so the
// S3 origin has to appear in img-src (photos/avatars) AND media-src (videos) or
// the browser blocks the load. Computed once at boot from runtime env so
// swapping S3_ENDPOINT only needs a container restart, not a rebuild.
const S3_ASSET_ORIGIN: string | null = (() => {
	if (!S3_CONFIG) return null;
	try {
		return new URL(S3_CONFIG.endpoint).origin;
	} catch {
		return null;
	}
})();

// Default sources used when a directive is absent and we need to add it.
const DIRECTIVE_DEFAULTS: Record<string, string> = {
	'img-src': "'self' data: blob:",
	'media-src': "'self' blob:"
};

function injectAssetOrigin(csp: string, origin: string): string {
	let result = csp;
	for (const directive of Object.keys(DIRECTIVE_DEFAULTS)) {
		const present = new RegExp(`(^|;)\\s*${directive}\\b`, 'i').test(result);
		if (present) {
			// Append the origin inside every matching directive. Callback form so
			// arbitrary characters in `origin` are not interpreted as backrefs.
			result = result.replace(
				new RegExp(`(${directive}\\b[^;]*)`, 'gi'),
				(_m, captured) => `${captured} ${origin}`
			);
		} else {
			result = `${result.replace(/;?\s*$/, '')}; ${directive} ${DIRECTIVE_DEFAULTS[directive]} ${origin}`;
		}
	}
	return result;
}

const securityHeaders: Handle = async ({ event, resolve }) => {
	const response = await resolve(event);

	response.headers.set('X-Frame-Options', 'DENY');
	response.headers.set('X-Content-Type-Options', 'nosniff');
	response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
	response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

	// CSP is normally emitted by SvelteKit (see the `csp` option in vite.config.ts) so
	// the per-render nonce flows through `%sveltekit.nonce%`. If a `+server.ts`
	// returns HTML without going through SvelteKit's renderer, fall back to a
	// strict no-inline baseline so it doesn't ship without any CSP at all.
	const contentType = response.headers.get('content-type') ?? '';
	if (contentType.startsWith('text/html') && !response.headers.has('content-security-policy')) {
		response.headers.set(
			'Content-Security-Policy',
			"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
		);
	}

	if (S3_ASSET_ORIGIN) {
		const csp = response.headers.get('content-security-policy');
		if (csp) {
			response.headers.set('content-security-policy', injectAssetOrigin(csp, S3_ASSET_ORIGIN));
		}
	}

	if (env.NODE_ENV === 'production') {
		response.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
	}

	return response;
};

// asset routes skip cookie refresh so responses stay cacheable
const ASSET_PATHS = [
	'/api/avatars/',
	'/api/photos/',
	'/api/documents/',
	'/api/calendar/',
	'/api/users/'
];

const authContext: Handle = async ({ event, resolve }) => {
	const isAsset = ASSET_PATHS.some((p) => event.url.pathname.startsWith(p));
	const { session, user } = await validateAuth(event, { refreshCookie: !isAsset });
	event.locals.session = session;
	event.locals.user = user;
	return resolve(event);
};

const twoFactorGate: Handle = async ({ event, resolve }) => {
	// Demo is read-only and uses shared passwordless accounts: 2FA is meaningless
	// and enrollment (a write) is blocked anyway, so never trap demo users at
	// /2fa-setup regardless of the app's require2fa setting.
	if (DEMO_MODE) return resolve(event);
	const user = event.locals.user;
	if (user) {
		const path = event.url.pathname;
		const allowed =
			path === '/2fa-setup' || path.startsWith('/2fa-setup/') || path.startsWith('/auth/');
		if (!allowed) {
			const { require2fa } = await getAppSettings();
			if (
				requiresTwoFactor(
					{ role: user.role, isOidc: user.isOidc, totpEnabled: user.totpEnabled },
					require2fa
				)
			) {
				if (path.startsWith('/api/')) {
					return new Response('Two-factor authentication required', { status: 403 });
				}
				redirect(303, '/2fa-setup');
			}
		}
	}
	return resolve(event);
};

const demoReadOnly: Handle = async ({ event, resolve }) => {
	if (DEMO_MODE && isDemoBlockedRequest(event.request.method, event.url.pathname)) {
		if (event.url.pathname.startsWith('/api')) {
			return Response.json({ error: 'This is a read-only demo.', demo: true }, { status: 403 });
		}
		event.cookies.set('einvault_demo_notice', '1', {
			path: '/',
			httpOnly: false,
			sameSite: 'lax',
			secure: isSecureRequest(event.request),
			maxAge: 30
		});
		redirect(303, demoReturnPath(event.request.headers.get('referer'), event.url.origin));
	}
	// Read path: prevent any CDN/proxy from caching authenticated HTML, so one
	// visitor's session-rendered page can never be served to another. This
	// is enforced server-side and does not depend on Cloudflare config.
	const response = await resolve(event);
	if (DEMO_MODE) {
		const ct = response.headers.get('content-type') ?? '';
		if (ct.includes('text/html')) {
			response.headers.set('Cache-Control', 'private, no-store');
			response.headers.append('Vary', 'Cookie');
		}
	}
	return response;
};

const localeDetect: Handle = async ({ event, resolve }) => {
	// Priority: user preference > cookie > Accept-Language > default.
	// In demo mode the visitor shares a seed account whose stored locale ('en')
	// can't be changed (read-only), so the per-visitor cookie must win instead.
	const cookieRaw = event.cookies.get('einvault_locale');
	const cookieLocale = cookieRaw ? resolveLocale(cookieRaw) : null;
	const locale = DEMO_MODE
		? (cookieLocale ?? parseAcceptLanguage(event.request.headers.get('accept-language')))
		: (event.locals.user?.locale ??
			cookieLocale ??
			parseAcceptLanguage(event.request.headers.get('accept-language')));

	event.locals.locale = locale;

	// Keep cookie in sync (skip for asset routes)
	const isAsset = ASSET_PATHS.some((p) => event.url.pathname.startsWith(p));
	if (!isAsset && event.cookies.get('einvault_locale') !== locale) {
		event.cookies.set('einvault_locale', locale, {
			path: '/',
			httpOnly: false,
			secure: event.request.headers.get('x-forwarded-proto') === 'https',
			sameSite: 'lax',
			maxAge: 60 * 60 * 24 * 365
		});
	}

	return resolve(event, {
		transformPageChunk: ({ html }) => html.replace('lang="en"', `lang="${locale}"`)
	});
};

// The (app), (admin) and (caretaker) layout role checks protect neither a form
// action (it runs before any load) nor a data request that skips the layouts.
// Enforce them here for every request to those groups; see route-guard.ts. Runs
// last so locals.locale is set for the message. Returns a Response (rather than
// throwing) so securityHeaders still applies.
//
// Remote functions (*.remote.ts) are not covered. For a /_app/remote call,
// SvelteKit takes url.pathname, and so event.route.id, from the client-supplied
// x-sveltekit-pathname header, so a caller can pick any route group. The same
// goes for every other url.pathname check in this file. If remote functions are
// adopted, each one needs its own role check. route-guard.test.ts fails while
// any exist so this gets revisited.
const routeGroupGuard: Handle = async ({ event, resolve }) => {
	const user = event.locals.user ? { role: event.locals.user.role } : null;
	const method = event.request.method;
	if (method === 'GET' || method === 'HEAD') {
		const action = routeGroupReadAction(event.route.id, user);
		if (action.type === 'allow') return resolve(event);
		// SvelteKit turns a redirect Response into a redirect payload for a data request.
		if (action.type === 'redirect') {
			return new Response(null, { status: 302, headers: { location: action.location } });
		}
		// A full page render runs every layout load, so the (admin) layout shows its
		// own 403 page. A data request may skip it, so refuse those here. No
		// endpoint (+server) lives under (admin); route-guard.test.ts keeps it so.
		if (!event.isDataRequest) return resolve(event);
		return Response.json(
			{ message: t(event.locals.locale, 'error.forbidden') },
			{ status: 403, headers: { 'cache-control': 'private, no-store' } }
		);
	}

	const decision = routeGroupDecision(event.route.id, user);
	if (decision === 'allow') return resolve(event);

	const status = decision === 'unauthenticated' ? 401 : 403;
	const message = t(event.locals.locale, status === 401 ? 'error.unauthorized' : 'error.forbidden');
	// use:enhance posts with Accept: application/json and reads an ActionResult;
	// an `error` result makes the client show the error page with this status.
	if ((event.request.headers.get('accept') ?? '').includes('application/json')) {
		return Response.json({ type: 'error', error: { message } }, { status });
	}
	// Plain form posts: send a signed-out user to the login page, as the layout
	// load would for a page view.
	if (status === 401) {
		return new Response(null, { status: 303, headers: { location: '/auth/login' } });
	}
	return new Response(message, {
		status,
		headers: { 'content-type': 'text/plain; charset=utf-8' }
	});
};

export const handle = sequence(
	securityHeaders,
	authContext,
	twoFactorGate,
	demoReadOnly,
	localeDetect,
	routeGroupGuard
);
