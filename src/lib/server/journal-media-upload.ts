import { error } from '@sveltejs/kit';
import { and, count, eq } from 'drizzle-orm';
import { t, type Locale } from '#lib/i18n/index.js';
import { db, schema } from '#lib/server/db/index.js';
import { generateId } from '#lib/server/utils.js';
import { getStorage, STORAGE_BACKEND } from '#lib/server/storage/index.js';
import { MAX_DAILY_MEDIA } from '#lib/server/env.js';
import { prepareMediaUpload } from '#lib/server/storage/media-upload.js';
import { kickWorker } from '#lib/server/video/worker.js';
import { MEDIA_ITEM_COLUMNS, WITH_LOGGER } from '#lib/server/media-columns.js';

export function journalMediaKey(companionId: string, date: string, filename: string): string {
	return `journal/${companionId}/${date}/${filename}`;
}

// Store one photo or video on a companion's journal day, creating the day's
// entry if there is none yet. Shared by the session upload route and the
// Bearer API so the daily cap, processing and storage can't drift. Callers do
// the role, shift and date checks first; this only verifies the companion
// exists. Errors carry a stable `code` for the Bearer API.
export async function addJournalMedia(opts: {
	userId: string;
	companionId: string;
	date: string;
	file: File | null;
	caption?: string | null;
	locale: Locale;
}) {
	const { userId, companionId, date, file, locale } = opts;

	const companion = await db.query.companions.findFirst({
		where: eq(schema.companions.id, companionId),
		columns: { id: true }
	});
	if (!companion) error(404, t(locale, 'error.companionNotFound'), { code: 'notFound' });

	let entry = await db.query.journalEntries.findFirst({
		where: and(
			eq(schema.journalEntries.companionId, companionId),
			eq(schema.journalEntries.date, date)
		)
	});

	if (!entry) {
		const [created] = await db
			.insert(schema.journalEntries)
			.values({ id: generateId(15), companionId, date, body: '', loggedBy: userId })
			.returning();
		entry = created;
	}

	const [{ value: mediaCount }] = await db
		.select({ value: count() })
		.from(schema.media)
		.where(eq(schema.media.entryId, entry.id));

	if (mediaCount >= MAX_DAILY_MEDIA) {
		error(400, t(locale, 'error.maxMediaExceeded', { max: MAX_DAILY_MEDIA }), {
			code: 'maxMediaExceeded'
		});
	}

	const mediaId = generateId(15);
	const prepared = await prepareMediaUpload(file, mediaId, locale);
	const { filename } = prepared;
	const key = journalMediaKey(companionId, date, filename);
	try {
		await getStorage().put({
			key,
			body: prepared.body,
			contentType: prepared.contentType
		});
	} catch (err) {
		console.error('[journal-media] storage put failed:', err);
		error(502, t(locale, 'error.fileNotFound'), { code: 'storageFailed' });
	}

	await db.insert(schema.media).values({
		id: mediaId,
		entryId: entry.id,
		filename,
		provider: STORAGE_BACKEND,
		storageKey: key,
		originalName: file?.name ?? null,
		mediaType: prepared.mediaType,
		mimeType: prepared.contentType,
		sizeBytes: prepared.sizeBytes,
		caption: opts.caption?.trim() || null,
		status: prepared.willTranscode ? 'processing' : 'ready',
		loggedBy: userId
	});

	if (prepared.willTranscode) kickWorker();

	const created = await db.query.media.findFirst({
		where: eq(schema.media.id, mediaId),
		columns: MEDIA_ITEM_COLUMNS,
		with: WITH_LOGGER
	});

	return {
		entryId: entry.id,
		media: created!,
		url: `/api/photos/journal/${companionId}/${date}/${filename}`
	};
}
