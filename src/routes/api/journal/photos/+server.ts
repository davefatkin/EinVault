import { error } from '@sveltejs/kit';
import { t } from '#lib/i18n/index.js';
import { localDateISO } from '#lib/date.js';
import { apiRoute } from '#lib/server/auth/api-request.js';
import { authorizeCompanions } from '#lib/server/companion-scope.js';
import { throwCareError } from '#lib/server/care-errors.js';
import { addJournalMedia } from '#lib/server/journal-media-upload.js';
import { exceedsLen, isValidDate } from '#lib/server/validation.js';
import { MAX_NOTE_LEN } from '#lib/server/env.js';

// Bearer-token endpoint: add a photo or video to a companion's journal day.
// The raw file is the request body, its Content-Type the media type
// (image/jpeg, video/mp4, ...); companionId, date (YYYY-MM-DD, default today)
// caption and filename (stored as the original name) go in the query string. A raw body rather than multipart because
// Kit's CSRF check rejects form content types from clients that send no Origin,
// which is every script and device. Same rules as the journal page upload:
// the daily cap applies, and caretakers may only add to today's entry of an
// assigned companion while on shift. Write-scope tokens may upload, like
// POST /api/journal. Not idempotent: a retry adds a second copy.
export const POST = apiRoute(async ({ event, user, locale }) => {
	const query = event.url.searchParams;
	const companionId = query.get('companionId');
	if (typeof companionId !== 'string' || !companionId) {
		error(400, t(locale, 'error.noCompanionsSelected'), { code: 'noCompanions' });
	}

	const rawDate = query.get('date');
	const date = typeof rawDate === 'string' && rawDate ? rawDate : localDateISO();
	if (!isValidDate(date)) error(400, t(locale, 'error.invalidDate'), { code: 'invalidDate' });

	const rawCaption = query.get('caption');
	const caption = typeof rawCaption === 'string' ? rawCaption : null;
	if (exceedsLen(caption, MAX_NOTE_LEN)) {
		error(400, t(locale, 'error.noteTooLong', { max: MAX_NOTE_LEN }), { code: 'captionTooLong' });
	}

	if (user.role === 'caretaker' && date !== localDateISO()) {
		error(403, t(locale, 'error.forbidden'), { code: 'forbidden' });
	}
	const resolved = await authorizeCompanions({ id: user.id, role: user.role }, [companionId]);
	if (!resolved.ok) throwCareError(resolved.code, locale);

	// Read the body only after the cheap checks, so a rejected call never
	// buffers an upload. prepareMediaUpload checks type, size and content.
	const type = (event.request.headers.get('content-type') ?? '').split(';')[0].trim();
	const bytes = await event.request.arrayBuffer().catch(() => null);
	const file =
		bytes && bytes.byteLength > 0
			? new File([bytes], query.get('filename') || 'upload', { type })
			: null;

	const { media, url } = await addJournalMedia({
		userId: user.id,
		companionId,
		date,
		file,
		caption,
		locale
	});

	return Response.json(
		{
			id: media.id,
			companionId,
			date,
			mediaType: media.mediaType,
			status: media.status,
			caption: media.caption,
			url
		},
		{ status: 201 }
	);
});
