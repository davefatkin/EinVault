import { asc, eq, inArray, or } from 'drizzle-orm';
import type { MessageKey } from '#lib/i18n/index.js';
import { db, schema } from '#lib/server/db/index.js';

/** A pet a form offers: active ones, plus archived ones already linked. */
export type CompanionOption = { id: string; name: string; isActive: boolean };

/** The pets the form offers: active ones, plus archived ones already linked, by name. */
export async function companionOptions(linkedIds: string[] = []): Promise<CompanionOption[]> {
	const { id, name, isActive } = schema.companions;
	return db
		.select({ id, name, isActive })
		.from(schema.companions)
		.where(
			linkedIds.length > 0 ? or(eq(isActive, true), inArray(id, linkedIds)) : eq(isActive, true)
		)
		.orderBy(asc(name), asc(id));
}

/**
 * Checked pets must all be on offer (an unknown id, or an archived pet that
 * wasn't linked, is refused) and at least one must be active, so the record
 * stays reachable. Null when fine; needsActiveKey is the caller's "needs an
 * active pet" message.
 */
export function companionsError(
	ids: string[],
	options: CompanionOption[],
	needsActiveKey: MessageKey
): MessageKey | null {
	const offered = new Map(options.map((o) => [o.id, o]));
	if (!ids.every((id) => offered.has(id))) return 'error.companionNotFound';
	if (!ids.some((id) => offered.get(id)?.isActive)) return needsActiveKey;
	return null;
}

/** Where a saved record opens: the route's pet while linked, else the first active linked pet. */
export function homeCompanion(
	routeCompanionId: string,
	ids: string[],
	options: CompanionOption[]
): string {
	if (ids.includes(routeCompanionId)) return routeCompanionId;
	return options.find((o) => o.isActive && ids.includes(o.id))?.id ?? routeCompanionId;
}
