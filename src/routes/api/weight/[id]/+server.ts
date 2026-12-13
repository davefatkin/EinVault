import { error } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { t } from '#lib/i18n/index.js';
import { db, schema } from '#lib/server/db/index.js';
import { apiRoute } from '#lib/server/auth/api-request.js';
import { listAllowedCompanions } from '#lib/server/companion-scope.js';
import { requireNoteOwnerScope } from '#lib/server/notes-api.js';

// DELETE /api/weight/{id}: owner data, like the Health page's deleteWeight
// action, so write-scope and caretaker tokens get 403. A missing entry and one
// on a companion the token can't access both read as 404, so ids can't be
// probed. Not idempotent: a retry after a lost response gets 404.
export const DELETE = apiRoute(async ({ event, user, scope, locale }) => {
	requireNoteOwnerScope(scope, user, locale);
	const entry = await db.query.weightEntries.findFirst({
		where: eq(schema.weightEntries.id, event.params.id!),
		columns: { id: true, companionId: true }
	});
	const allowed = entry && (await listAllowedCompanions(user)).includes(entry.companionId);
	if (!entry || !allowed) error(404, t(locale, 'error.entryNotFound'), { code: 'notFound' });

	await db.delete(schema.weightEntries).where(eq(schema.weightEntries.id, entry.id));
	return new Response(null, { status: 204 });
});
