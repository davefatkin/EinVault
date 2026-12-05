import { and, eq, isNull } from 'drizzle-orm';
import { db, schema } from '#lib/server/db/index.js';
import { generateId } from '#lib/server/utils.js';

export const MAX_ACTIVITY_NAME_LEN = 120;
export const MAX_ACTIVITY_DESCRIPTION_LEN = 10000;
export const MAX_ACTIVITY_WHERE_LEN = 500;
export const MAX_ACTIVITY_LINKS = 10;

// Shared projection for activity labels/details shown alongside logged events.
// Keep this explicit so event queries never expose creator or archive metadata.
export const CUSTOM_ACTIVITY_COLUMNS = {
	name: true,
	description: true,
	links: true,
	whereToDo: true
} as const;

export type CustomActivityInput = {
	name: string;
	description: string | null;
	links: string[];
	whereToDo: string | null;
};

export type CustomActivityFormError =
	'nameRequired' | 'nameTooLong' | 'descriptionTooLong' | 'whereTooLong' | 'invalidLink';

export type CustomActivityFormResult =
	{ ok: true; value: CustomActivityInput } | { ok: false; error: CustomActivityFormError };

export function normalizeActivityLinks(raw: string): string[] {
	return [
		...new Set(
			raw
				.split(/\r?\n/)
				.map((value) => value.trim())
				.filter(Boolean)
		)
	].slice(0, MAX_ACTIVITY_LINKS);
}

export function validActivityLink(value: string): boolean {
	try {
		const url = new URL(value);
		return url.protocol === 'http:' || url.protocol === 'https:';
	} catch {
		return false;
	}
}

export function parseCustomActivityForm(data: FormData): CustomActivityFormResult {
	const name = String(data.get('name') ?? '').trim();
	const description = String(data.get('description') ?? '').trim() || null;
	const whereToDo = String(data.get('whereToDo') ?? '').trim() || null;
	const links = normalizeActivityLinks(String(data.get('links') ?? ''));

	if (!name) return { ok: false, error: 'nameRequired' };
	if (name.length > MAX_ACTIVITY_NAME_LEN) return { ok: false, error: 'nameTooLong' };
	if (description && description.length > MAX_ACTIVITY_DESCRIPTION_LEN)
		return { ok: false, error: 'descriptionTooLong' };
	if (whereToDo && whereToDo.length > MAX_ACTIVITY_WHERE_LEN)
		return { ok: false, error: 'whereTooLong' };
	if (links.length > MAX_ACTIVITY_LINKS || links.some((link) => !validActivityLink(link)))
		return { ok: false, error: 'invalidLink' };

	return { ok: true, value: { name, description, links, whereToDo } };
}

export async function listCustomActivities() {
	return db.query.customActivities.findMany({
		where: isNull(schema.customActivities.archivedAt),
		orderBy: (activity, { asc }) => [asc(activity.name)]
	});
}

export async function getCustomActivity(id: string) {
	return db.query.customActivities.findFirst({
		where: and(eq(schema.customActivities.id, id), isNull(schema.customActivities.archivedAt))
	});
}

export async function createCustomActivity(userId: string, input: CustomActivityInput) {
	const now = new Date();
	const activity = {
		id: generateId(),
		name: input.name,
		description: input.description,
		links: input.links,
		whereToDo: input.whereToDo,
		createdBy: userId,
		createdAt: now,
		updatedAt: now
	};
	await db.insert(schema.customActivities).values(activity);
	return activity;
}
