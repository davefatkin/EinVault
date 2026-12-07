import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm';
import { db, schema } from '#lib/server/db/index.js';
import { generateId } from '#lib/server/utils.js';
import {
	CUSTOM_ACTIVITY_INSTRUCTIONS_MAX,
	CUSTOM_ACTIVITY_NAME_MAX,
	isValidIcon,
	type CustomActivityOption
} from '#lib/customActivities.js';
import type { DailyEventType } from '#lib/activityTypes.js';

const { customActivities, dailyEvents } = schema;

export type CustomActivityInput = {
	name: string;
	icon: string | null;
	instructions: string | null;
	hasDuration: boolean;
};

export type CustomActivityFormError =
	'nameRequired' | 'nameTooLong' | 'iconInvalid' | 'instructionsTooLong';

function field(data: FormData, key: string): string {
	const v = data.get(key);
	return typeof v === 'string' ? v.trim() : '';
}

export function parseCustomActivityForm(
	data: FormData
): { ok: true; value: CustomActivityInput } | { ok: false; error: CustomActivityFormError } {
	const name = field(data, 'name');
	if (!name) return { ok: false, error: 'nameRequired' };
	if (name.length > CUSTOM_ACTIVITY_NAME_MAX) return { ok: false, error: 'nameTooLong' };
	const icon = field(data, 'icon') || null;
	if (icon !== null && !isValidIcon(icon)) return { ok: false, error: 'iconInvalid' };
	const instructions = field(data, 'instructions') || null;
	if (instructions !== null && instructions.length > CUSTOM_ACTIVITY_INSTRUCTIONS_MAX) {
		return { ok: false, error: 'instructionsTooLong' };
	}
	return {
		ok: true,
		value: { name, icon, instructions, hasDuration: data.get('hasDuration') === 'on' }
	};
}

function isUniqueViolation(err: unknown): boolean {
	return (
		typeof err === 'object' &&
		err !== null &&
		(err as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE'
	);
}

async function nameTaken(name: string, exceptId?: string): Promise<boolean> {
	const rows = await db
		.select({ id: customActivities.id })
		.from(customActivities)
		.where(
			and(
				sql`lower(${customActivities.name}) = lower(${name})`,
				isNull(customActivities.archivedAt),
				exceptId ? ne(customActivities.id, exceptId) : undefined
			)
		)
		.limit(1);
	return rows.length > 0;
}

export async function createCustomActivity(
	userId: string,
	input: CustomActivityInput
): Promise<{ ok: true; id: string } | { ok: false; error: 'duplicate' }> {
	if (await nameTaken(input.name)) return { ok: false, error: 'duplicate' };
	const id = generateId(15);
	const now = new Date();
	try {
		await db.insert(customActivities).values({
			id,
			name: input.name,
			icon: input.icon,
			instructions: input.instructions,
			hasDuration: input.hasDuration,
			createdBy: userId,
			createdAt: now,
			updatedAt: now
		});
	} catch (err) {
		if (isUniqueViolation(err)) return { ok: false, error: 'duplicate' };
		throw err;
	}
	return { ok: true, id };
}

export async function updateCustomActivity(
	id: string,
	input: CustomActivityInput
): Promise<{ ok: true } | { ok: false; error: 'duplicate' | 'notFound' }> {
	const existing = await findCustomActivity(id);
	if (!existing) return { ok: false, error: 'notFound' };
	// Only active rows participate in the unique index.
	if (!existing.archivedAt && (await nameTaken(input.name, id))) {
		return { ok: false, error: 'duplicate' };
	}
	try {
		await db
			.update(customActivities)
			.set({
				name: input.name,
				icon: input.icon,
				instructions: input.instructions,
				hasDuration: input.hasDuration,
				updatedAt: new Date()
			})
			.where(eq(customActivities.id, id));
	} catch (err) {
		if (isUniqueViolation(err)) return { ok: false, error: 'duplicate' };
		throw err;
	}
	return { ok: true };
}

export async function archiveCustomActivity(
	id: string
): Promise<{ ok: true } | { ok: false; error: 'notFound' }> {
	const existing = await findCustomActivity(id);
	if (!existing) return { ok: false, error: 'notFound' };
	if (!existing.archivedAt) {
		const now = new Date();
		await db
			.update(customActivities)
			.set({ archivedAt: now, updatedAt: now })
			.where(eq(customActivities.id, id));
	}
	return { ok: true };
}

export async function unarchiveCustomActivity(
	id: string
): Promise<{ ok: true } | { ok: false; error: 'duplicate' | 'notFound' }> {
	const rows = await db
		.select({
			name: customActivities.name,
			archivedAt: customActivities.archivedAt
		})
		.from(customActivities)
		.where(eq(customActivities.id, id))
		.limit(1);
	const row = rows[0];
	if (!row) return { ok: false, error: 'notFound' };
	if (!row.archivedAt) return { ok: true };
	if (await nameTaken(row.name, id)) return { ok: false, error: 'duplicate' };
	try {
		await db
			.update(customActivities)
			.set({ archivedAt: null, updatedAt: new Date() })
			.where(eq(customActivities.id, id));
	} catch (err) {
		if (isUniqueViolation(err)) return { ok: false, error: 'duplicate' };
		throw err;
	}
	return { ok: true };
}

const byNameCi = sql`lower(${customActivities.name})`;

export async function listActiveCustomActivities(): Promise<CustomActivityOption[]> {
	return db
		.select({
			id: customActivities.id,
			name: customActivities.name,
			icon: customActivities.icon,
			hasDuration: customActivities.hasDuration,
			instructions: customActivities.instructions
		})
		.from(customActivities)
		.where(isNull(customActivities.archivedAt))
		.orderBy(asc(byNameCi), asc(customActivities.id));
}

export async function findCustomActivity(
	id: string
): Promise<{ id: string; hasDuration: boolean; archivedAt: Date | null } | null> {
	const rows = await db
		.select({
			id: customActivities.id,
			hasDuration: customActivities.hasDuration,
			archivedAt: customActivities.archivedAt
		})
		.from(customActivities)
		.where(eq(customActivities.id, id))
		.limit(1);
	return rows[0] ?? null;
}

export type ManagedCustomActivity = CustomActivityOption & {
	archivedAt: Date | null;
	sessions: number;
	totalMinutes: number;
	lastLoggedAt: Date | null;
};

export async function listManagedCustomActivities(): Promise<ManagedCustomActivity[]> {
	const rows = await db
		.select({
			id: customActivities.id,
			name: customActivities.name,
			icon: customActivities.icon,
			hasDuration: customActivities.hasDuration,
			instructions: customActivities.instructions,
			archivedAt: customActivities.archivedAt
		})
		.from(customActivities)
		.orderBy(asc(byNameCi), asc(customActivities.id));

	// A multi-companion log is one session (shared event_group_id) whose
	// duration is counted once.
	const totals = db.all<{
		custom_activity_id: string;
		sessions: number;
		total: number;
		last: number;
	}>(sql`
		SELECT custom_activity_id, COUNT(*) AS sessions, SUM(mins) AS total, MAX(last) AS last
		FROM (
			SELECT custom_activity_id, COALESCE(event_group_id, id) AS sid,
				MAX(COALESCE(duration_minutes, 0)) AS mins, MAX(logged_at) AS last
			FROM ${dailyEvents} WHERE custom_activity_id IS NOT NULL
			GROUP BY custom_activity_id, sid
		) GROUP BY custom_activity_id
	`);
	const byId = new Map(totals.map((t) => [t.custom_activity_id, t]));
	return rows.map((r) => {
		const t = byId.get(r.id);
		return {
			...r,
			sessions: t?.sessions ?? 0,
			totalMinutes: t?.total ?? 0,
			lastLoggedAt: t ? new Date(t.last * 1000) : null
		};
	});
}

/**
 * Validates a parsed activity choice against the custom activity table. A custom
 * id requires type `other` and an existing row; archived rows are accepted so
 * old shortcuts and edits keep working.
 */
export async function resolveCustomActivityChoice(choice: {
	type: DailyEventType;
	customActivityId: string | null;
}): Promise<
	| { ok: true; custom: { id: string; hasDuration: boolean } | null }
	| { ok: false; code: 'invalidActivity' }
> {
	if (!choice.customActivityId) return { ok: true, custom: null };
	if (choice.type !== 'other') return { ok: false, code: 'invalidActivity' };
	const row = await findCustomActivity(choice.customActivityId);
	if (!row) return { ok: false, code: 'invalidActivity' };
	return { ok: true, custom: { id: row.id, hasDuration: row.hasDuration } };
}

export async function listCustomActivitiesForApi(): Promise<
	{ id: string; name: string; icon: string | null; hasDuration: boolean; archived: boolean }[]
> {
	const rows = await db
		.select({
			id: customActivities.id,
			name: customActivities.name,
			icon: customActivities.icon,
			hasDuration: customActivities.hasDuration,
			archivedAt: customActivities.archivedAt
		})
		.from(customActivities)
		.orderBy(asc(byNameCi), asc(customActivities.id));
	return rows.map(({ archivedAt, ...r }) => ({ ...r, archived: archivedAt !== null }));
}
