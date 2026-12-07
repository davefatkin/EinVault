import { and, asc, eq, inArray } from 'drizzle-orm';
import { db, schema } from '#lib/server/db/index.js';
import { generateId } from '#lib/server/utils.js';
import { logDailyEvent } from '#lib/server/daily-events.js';
import { listAllowedCompanions } from '#lib/server/companion-scope.js';
import type { DailyEventType, UserRole } from '#lib/server/validation.js';
import { durationAllowed, type CustomActivityRef } from '#lib/customActivities.js';
import { resolveCustomActivityChoice } from '#lib/server/custom-activities.js';
import { parseSubtypes } from '#lib/activitySubtypes.js';
import { isActivityAllowed, toSpecies } from '#lib/species.js';
import { isMedicationActive } from '#lib/medications.js';
import { localDateISO } from '#lib/date.js';
import { isDoseCovered, logDose } from '#lib/server/medications.js';
import type { QuickLogItemInput, QuickLogItemView, QuickLogRun } from '#lib/quickLogItems.js';

export interface QuickLogInput {
	name: string;
	items: QuickLogItemInput[];
	isEnabled: boolean;
	companionIds: string[];
}

function normalizeSubtypes(type: DailyEventType, subtypes: string[]): string[] | null {
	const list = parseSubtypes(type, subtypes);
	return list.length ? list : null;
}

function parseLastCompanionIds(raw: string | null): string[] {
	if (!raw) return [];
	try {
		const parsed = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed.filter((v) => typeof v === 'string') : [];
	} catch {
		return [];
	}
}

// Ids from `ids` whose species allows at least one of `types`. One query for
// the whole set. Applied at save (so assignments stay clean) and again at run
// time (a companion's species can change after the quick log was set up).
async function filterBySpecies(ids: string[], types: DailyEventType[]): Promise<string[]> {
	if (ids.length === 0) return [];
	const rows = await db.query.companions.findMany({
		where: inArray(schema.companions.id, ids),
		columns: { id: true, species: true }
	});
	const ok = new Set(
		rows
			.filter((r) => types.some((type) => isActivityAllowed(toSpecies(r.species), type)))
			.map((r) => r.id)
	);
	return ids.filter((id) => ok.has(id));
}

type ItemRow = typeof schema.quickLogItems.$inferSelect & {
	medication: { name: string; companionId: string } | null;
	customActivity: CustomActivityRef | null;
};

const ITEM_RELATIONS = {
	medication: { columns: { name: true, companionId: true } },
	customActivity: { columns: { name: true, icon: true, hasDuration: true } }
} as const;

function toItemViews(rows: ItemRow[]): QuickLogItemView[] {
	const views: QuickLogItemView[] = [];
	for (const r of [...rows].sort((a, b) => a.position - b.position)) {
		if (r.kind === 'dose') {
			if (!r.medicationId || !r.medication) continue;
			views.push({
				id: r.id,
				position: r.position,
				kind: 'dose',
				medicationId: r.medicationId,
				medicationName: r.medication.name,
				companionId: r.medication.companionId
			});
		} else if (r.type) {
			views.push({
				id: r.id,
				position: r.position,
				kind: 'activity',
				type: r.type,
				subtypes: r.subtypes ?? [],
				durationMinutes: r.durationMinutes,
				note: r.note,
				customActivityId: r.customActivityId,
				customActivity: r.customActivity
			});
		}
	}
	return views;
}

// Active medications a quick log may give a dose of: those of the companions
// the user may act on. Caretakers get none (dose items are owner-only).
export async function listDoseMedicationOptions(user: { id: string; role: UserRole }) {
	if (user.role === 'caretaker') return [];
	const ids = await listAllowedCompanions(user);
	if (ids.length === 0) return [];
	const today = localDateISO();
	const rows = await db.query.medications.findMany({
		where: inArray(schema.medications.companionId, ids),
		columns: { id: true, name: true, companionId: true, endedOn: true },
		orderBy: (m, { asc }) => [asc(m.name), asc(m.id)]
	});
	return rows
		.filter((m) => isMedicationActive(m.endedOn, today))
		.map(({ id, name, companionId }) => ({ id, name, companionId }));
}

// Full list for the management page, assignments and items included.
export async function listQuickLogs(userId: string) {
	const rows = await db.query.quickLogs.findMany({
		where: eq(schema.quickLogs.userId, userId),
		with: {
			companions: { columns: { companionId: true } },
			items: { with: ITEM_RELATIONS }
		},
		orderBy: (q, { asc }) => [asc(q.sortOrder), asc(q.createdAt)]
	});
	return rows.map((row) => ({ ...row, items: toItemViews(row.items) }));
}

function activityTypes(items: { kind: string; type?: DailyEventType | null }[]): DailyEventType[] {
	return items.flatMap((i) => (i.kind === 'activity' && i.type ? [i.type] : []));
}

/** A save the user has to correct; `code` names the quickLog.error.* message. */
export class QuickLogItemsError extends Error {
	constructor(readonly code: 'doseCompanion' | 'invalidActivity') {
		super(`Quick log items rejected: ${code}`);
	}
}

// Validates and normalizes submitted items for one save: at least one
// activity; activity duration/subtypes normalized. Caretakers never keep
// doses. A dose for a companion outside the (already filtered) assignment is
// refused, not dropped; an ended medication's dose is kept (runs skip it).
// Returns insert-ready rows plus the first activity, which the legacy
// quick_logs columns mirror.
async function prepareItems(
	user: { id: string; role: UserRole },
	items: QuickLogItemInput[],
	companionIds: string[]
) {
	if (!items.some((i) => i.kind === 'activity')) {
		throw new Error('A quick log needs at least one activity item');
	}
	const medIds = [...new Set(items.flatMap((i) => (i.kind === 'dose' ? [i.medicationId] : [])))];
	const meds =
		user.role !== 'caretaker' && medIds.length > 0
			? await db.query.medications.findMany({
					where: inArray(schema.medications.id, medIds),
					columns: { id: true, companionId: true }
				})
			: [];
	const companionOf = new Map(meds.map((m) => [m.id, m.companionId]));

	const rows: Omit<typeof schema.quickLogItems.$inferInsert, 'quickLogId'>[] = [];
	for (const item of items) {
		if (item.kind === 'activity') {
			const choice = await resolveCustomActivityChoice({
				type: item.type,
				customActivityId: item.customActivityId
			});
			if (!choice.ok) throw new QuickLogItemsError(choice.code);
			rows.push({
				id: generateId(15),
				position: rows.length,
				kind: 'activity',
				type: item.type,
				customActivityId: choice.custom?.id ?? null,
				subtypes: normalizeSubtypes(item.type, item.subtypes),
				durationMinutes: durationAllowed(item.type, choice.custom) ? item.durationMinutes : null,
				note: item.note
			});
			continue;
		}
		const companionId = companionOf.get(item.medicationId);
		if (!companionId) continue; // caretaker, or no such medication
		if (!companionIds.includes(companionId)) throw new QuickLogItemsError('doseCompanion');
		rows.push({
			id: generateId(15),
			position: rows.length,
			kind: 'dose',
			medicationId: item.medicationId
		});
	}
	const first = rows.find((r) => r.kind === 'activity')!;
	return { rows, first: first as typeof first & { type: DailyEventType } };
}

export interface QuickLogButton {
	id: string;
	name: string;
	// First activity item's type (the button icon).
	type: DailyEventType;
	// First activity item's custom activity, when it has one.
	customActivity: CustomActivityRef | null;
	durationMinutes: number | null;
	subtypes: string[];
	note: string | null;
	items: QuickLogItemView[];
	rememberAlso: boolean;
	companionIds: string[];
	// Resolved prefill: remembered targets ∩ allowed, seeded with the page's
	// primary companion when given. Never empty unless the quick log has no
	// executable target at all.
	prefillCompanionIds: string[];
}

// Enabled buttons for rendering. companionId scopes to a detail page (only
// quick logs assigned to that companion, prefill always includes it).
export async function listQuickLogButtons(
	user: { id: string; role: UserRole },
	companionId?: string
): Promise<QuickLogButton[]> {
	const rows = await db.query.quickLogs.findMany({
		where: and(eq(schema.quickLogs.userId, user.id), eq(schema.quickLogs.isEnabled, true)),
		with: {
			companions: { columns: { companionId: true } },
			items: { with: ITEM_RELATIONS }
		},
		orderBy: (q, { asc }) => [asc(q.sortOrder), asc(q.createdAt)]
	});
	const allowedIds = await listAllowedCompanions(user);
	const allowed = new Set(allowedIds);
	const speciesRows = allowedIds.length
		? await db.query.companions.findMany({
				where: inArray(schema.companions.id, allowedIds),
				columns: { id: true, species: true }
			})
		: [];
	const speciesById = new Map(speciesRows.map((r) => [r.id, toSpecies(r.species)]));

	return rows
		.map((row) => {
			const items = toItemViews(row.items);
			const firstActivity = items.find((i) => i.kind === 'activity');
			const types = activityTypes(items);
			const assigned = row.companions
				.map((c) => c.companionId)
				.filter(
					(id) =>
						allowed.has(id) &&
						types.some((type) => isActivityAllowed(speciesById.get(id) ?? 'dog', type))
				);
			const remembered = parseLastCompanionIds(row.lastCompanionIds).filter((id) =>
				assigned.includes(id)
			);
			let prefill = remembered.length > 0 ? remembered : assigned;
			if (companionId) {
				prefill = [...new Set([companionId, ...prefill])].filter((id) => assigned.includes(id));
			}
			return {
				id: row.id,
				name: row.name,
				type: firstActivity?.type ?? row.type,
				customActivity: firstActivity?.kind === 'activity' ? firstActivity.customActivity : null,
				durationMinutes: row.durationMinutes,
				subtypes: row.subtypes ?? [],
				note: row.note,
				items,
				rememberAlso: row.rememberAlso,
				companionIds: assigned,
				prefillCompanionIds: prefill
			};
		})
		.filter(
			(b) => b.companionIds.length > 0 && (!companionId || b.companionIds.includes(companionId))
		);
}

export async function createQuickLog(
	user: { id: string; role: UserRole },
	input: QuickLogInput
): Promise<string> {
	const allowed = new Set(await listAllowedCompanions(user));
	const companionIds = await filterBySpecies(
		input.companionIds.filter((id) => allowed.has(id)),
		activityTypes(input.items)
	);
	const { rows, first } = await prepareItems(user, input.items, companionIds);
	const existing = await listQuickLogs(user.id);
	const sortOrder = existing.length > 0 ? Math.max(...existing.map((q) => q.sortOrder)) + 1 : 0;
	const id = generateId(15);

	db.transaction((tx) => {
		tx.insert(schema.quickLogs)
			.values({
				id,
				userId: user.id,
				name: input.name,
				type: first.type,
				durationMinutes: first.durationMinutes,
				subtypes: first.subtypes,
				note: first.note,
				sortOrder,
				isEnabled: input.isEnabled
			})
			.run();
		tx.insert(schema.quickLogItems)
			.values(rows.map((r) => ({ ...r, quickLogId: id })))
			.run();
		if (companionIds.length > 0) {
			tx.insert(schema.quickLogCompanions)
				.values(companionIds.map((companionId) => ({ quickLogId: id, companionId })))
				.run();
		}
	});
	return id;
}

export async function updateQuickLog(
	user: { id: string; role: UserRole },
	id: string,
	input: QuickLogInput
): Promise<boolean> {
	const existing = await db.query.quickLogs.findFirst({
		where: and(eq(schema.quickLogs.id, id), eq(schema.quickLogs.userId, user.id))
	});
	if (!existing) return false;

	const allowed = new Set(await listAllowedCompanions(user));
	const companionIds = await filterBySpecies(
		input.companionIds.filter((idc) => allowed.has(idc)),
		activityTypes(input.items)
	);
	const { rows, first } = await prepareItems(user, input.items, companionIds);

	db.transaction((tx) => {
		tx.update(schema.quickLogs)
			.set({
				name: input.name,
				type: first.type,
				durationMinutes: first.durationMinutes,
				subtypes: first.subtypes,
				note: first.note,
				isEnabled: input.isEnabled
			})
			.where(eq(schema.quickLogs.id, id))
			.run();
		tx.delete(schema.quickLogItems).where(eq(schema.quickLogItems.quickLogId, id)).run();
		tx.insert(schema.quickLogItems)
			.values(rows.map((r) => ({ ...r, quickLogId: id })))
			.run();
		// Assignment set is replaced wholesale (delete-all-then-reinsert, same as
		// admin caretaker assignment).
		tx.delete(schema.quickLogCompanions).where(eq(schema.quickLogCompanions.quickLogId, id)).run();
		if (companionIds.length > 0) {
			tx.insert(schema.quickLogCompanions)
				.values(companionIds.map((companionId) => ({ quickLogId: id, companionId })))
				.run();
		}
	});
	return true;
}

export async function deleteQuickLog(userId: string, id: string): Promise<boolean> {
	const result = await db
		.delete(schema.quickLogs)
		.where(and(eq(schema.quickLogs.id, id), eq(schema.quickLogs.userId, userId)));
	return result.changes > 0;
}

export async function setQuickLogEnabled(
	userId: string,
	id: string,
	isEnabled: boolean
): Promise<boolean> {
	const result = await db
		.update(schema.quickLogs)
		.set({ isEnabled })
		.where(and(eq(schema.quickLogs.id, id), eq(schema.quickLogs.userId, userId)));
	return result.changes > 0;
}

// Swap sortOrder with the neighbor; renumbers 0..n-1 on the way so legacy
// default-0 rows self-heal into a stable order.
export async function moveQuickLog(userId: string, id: string, dir: 'up' | 'down'): Promise<void> {
	const list = await listQuickLogs(userId);
	const index = list.findIndex((q) => q.id === id);
	if (index === -1) return;
	const target = dir === 'up' ? index - 1 : index + 1;
	if (target < 0 || target >= list.length) return;

	const order = list.map((q) => q.id);
	[order[index], order[target]] = [order[target], order[index]];

	db.transaction((tx) => {
		order.forEach((qid, i) => {
			tx.update(schema.quickLogs)
				.set({ sortOrder: i })
				.where(and(eq(schema.quickLogs.id, qid), eq(schema.quickLogs.userId, userId)))
				.run();
		});
	});
}

// Share = copy: each active recipient gets an independent duplicate appended
// to their own list. Assignments are intersected with what the recipient may
// target (caretaker recipients only keep companions they're assigned to).
// Returns how many copies were created.
export async function shareQuickLog(
	ownerId: string,
	id: string,
	recipientUserIds: string[]
): Promise<number> {
	const source = await db.query.quickLogs.findFirst({
		where: and(eq(schema.quickLogs.id, id), eq(schema.quickLogs.userId, ownerId)),
		with: {
			companions: { columns: { companionId: true } },
			items: { with: ITEM_RELATIONS }
		}
	});
	if (!source) return 0;
	const sourceItems = toItemViews(source.items);

	const recipients = recipientUserIds.length
		? await db.query.users.findMany({
				where: and(inArray(schema.users.id, recipientUserIds), eq(schema.users.isActive, true))
			})
		: [];

	let copied = 0;
	for (const recipient of recipients) {
		if (recipient.id === ownerId) continue;
		const allowed = new Set(
			await listAllowedCompanions({ id: recipient.id, role: recipient.role })
		);
		const companionIds = source.companions
			.map((c) => c.companionId)
			.filter((cid) => allowed.has(cid));
		// A recipient who can target none of the source's companions would get a
		// dead, unusable copy — skip them (and don't inflate the "copied to N"
		// count) rather than inserting an empty quick log.
		if (companionIds.length === 0) continue;
		// Doses never reach caretakers or companions the recipient can't target.
		const copyItems = sourceItems.filter(
			(i) =>
				i.kind === 'activity' ||
				(recipient.role !== 'caretaker' && companionIds.includes(i.companionId))
		);
		const existing = await listQuickLogs(recipient.id);
		const sortOrder = existing.length > 0 ? Math.max(...existing.map((q) => q.sortOrder)) + 1 : 0;
		const copyId = generateId(15);

		db.transaction((tx) => {
			tx.insert(schema.quickLogs)
				.values({
					id: copyId,
					userId: recipient.id,
					name: source.name,
					type: source.type,
					durationMinutes: source.durationMinutes,
					subtypes: source.subtypes,
					note: source.note,
					sortOrder,
					// Shared copies arrive disabled: the recipient must opt in from their
					// own list before it renders as a tappable button. Prevents a peer
					// silently injecting a live logging button into someone else's UI.
					isEnabled: false
				})
				.run();
			tx.insert(schema.quickLogItems)
				.values(
					copyItems.map((i, position) => ({
						id: generateId(15),
						quickLogId: copyId,
						position,
						kind: i.kind,
						type: i.kind === 'activity' ? i.type : null,
						customActivityId: i.kind === 'activity' ? i.customActivityId : null,
						subtypes: i.kind === 'activity' && i.subtypes.length ? i.subtypes : null,
						durationMinutes: i.kind === 'activity' ? i.durationMinutes : null,
						note: i.kind === 'activity' ? i.note : null,
						medicationId: i.kind === 'dose' ? i.medicationId : null
					}))
				)
				.run();
			tx.insert(schema.quickLogCompanions)
				.values(companionIds.map((companionId) => ({ quickLogId: copyId, companionId })))
				.run();
		});
		copied++;
	}
	return copied;
}

export type ExecuteQuickLogError =
	| 'notFound'
	| 'disabled'
	| 'noTargets'
	| 'noActiveShift'
	| 'notAssigned'
	| 'typeNotAllowedForSpecies'
	| 'invalidSubtype'
	| 'invalidActivity';

// Run a quick log: resolve targets, run the activity items through
// logDailyEvent, then the dose items through logDose (skipping doses already
// covered), then apply the remember rule. companionIds omitted (API path) →
// the resolved prefill set. rememberSelection omitted (API path) → the stored
// memory is never touched.
export async function executeQuickLog(opts: {
	user: { id: string; role: UserRole };
	quickLogId: string;
	companionIds?: string[];
	loggedAt?: Date;
	rememberSelection?: boolean;
}): Promise<
	{ ok: true; run: QuickLogRun; ids: string[] } | { ok: false; code: ExecuteQuickLogError }
> {
	const quickLog = await db.query.quickLogs.findFirst({
		where: and(eq(schema.quickLogs.id, opts.quickLogId), eq(schema.quickLogs.userId, opts.user.id)),
		with: {
			companions: { columns: { companionId: true } },
			items: { orderBy: asc(schema.quickLogItems.position) }
		}
	});
	if (!quickLog) return { ok: false, code: 'notFound' };
	if (!quickLog.isEnabled) return { ok: false, code: 'disabled' };

	const activities = quickLog.items.filter((i) => i.kind === 'activity' && i.type);
	const allTypes = activityTypes(activities);

	// Stored or submitted targets that no activity item allows (a companion's
	// species changed after the quick log was set up) are skipped, like archived ones.
	const assigned = new Set(quickLog.companions.map((c) => c.companionId));
	const allowed = new Set(await listAllowedCompanions(opts.user));
	const assignedAllowed = [...assigned].filter((id) => allowed.has(id));
	let targets: string[];
	if (opts.companionIds && opts.companionIds.length > 0) {
		// Narrowed once to active, permitted companions so doses obey the same set as activities.
		targets = opts.companionIds.filter((id) => assignedAllowed.includes(id));
		if (targets.length === 0) return { ok: false, code: 'noTargets' };
		targets = await filterBySpecies(targets, allTypes);
	} else {
		if (assignedAllowed.length === 0) return { ok: false, code: 'noTargets' };
		// Species first, so a remembered target that changed species falls back
		// to the assigned set the same way listQuickLogButtons' prefill does.
		const eligible = await filterBySpecies(assignedAllowed, allTypes);
		const remembered = parseLastCompanionIds(quickLog.lastCompanionIds).filter((id) =>
			eligible.includes(id)
		);
		targets = remembered.length > 0 ? remembered : eligible;
	}
	if (targets.length === 0) return { ok: false, code: 'typeNotAllowedForSpecies' };

	const loggedAt = opts.loggedAt ?? new Date();
	const run: QuickLogRun = { eventIds: [], doses: [], skipped: [] };
	let firstError: ExecuteQuickLogError | null = null;
	for (const item of activities) {
		const type = item.type!;
		const itemTargets = await filterBySpecies(targets, [type]);
		if (itemTargets.length === 0) {
			run.skipped.push({ itemId: item.id, reason: 'speciesNotAllowed' });
			continue;
		}
		const result = await logDailyEvent(opts.user, itemTargets, {
			type,
			customActivityId: item.customActivityId,
			notes: item.note,
			durationMinutes: item.durationMinutes,
			subtypes: item.subtypes,
			loggedAt
		});
		if (result.ok) run.eventIds.push(...result.ids);
		else {
			firstError ??= result.code;
			run.skipped.push({ itemId: item.id, reason: 'notAllowed' });
		}
	}
	if (run.eventIds.length === 0) {
		return { ok: false, code: firstError ?? 'typeNotAllowedForSpecies' };
	}

	const doseItems = quickLog.items.filter((i) => i.kind === 'dose');
	const meds = doseItems.length
		? await db.query.medications.findMany({
				where: inArray(
					schema.medications.id,
					doseItems.flatMap((i) => (i.medicationId ? [i.medicationId] : []))
				),
				columns: { id: true, companionId: true, endedOn: true }
			})
		: [];
	const medById = new Map(meds.map((m) => [m.id, m]));
	const today = localDateISO();
	for (const item of doseItems) {
		const medicationId = item.medicationId;
		const med = medicationId ? medById.get(medicationId) : undefined;
		if (opts.user.role === 'caretaker') {
			run.skipped.push({ itemId: item.id, reason: 'caretaker' });
		} else if (!medicationId || !med) {
			run.skipped.push({ itemId: item.id, reason: 'notFound' });
		} else if (!targets.includes(med.companionId)) {
			run.skipped.push({ itemId: item.id, reason: 'notTargeted' });
		} else if (!isMedicationActive(med.endedOn, today)) {
			run.skipped.push({ itemId: item.id, reason: 'ended' });
		} else if (await isDoseCovered(medicationId)) {
			run.skipped.push({ itemId: item.id, reason: 'alreadyGiven' });
		} else {
			const res = await logDose(medicationId, opts.user);
			if (typeof res === 'string') {
				// 'future' needs a givenAt, which is never passed here.
				run.skipped.push({ itemId: item.id, reason: res as Exclude<typeof res, 'future'> });
			} else {
				run.doses.push({
					doseId: res.doseId,
					medicationId,
					companionId: med.companionId,
					completedReminderId: res.completedReminderId
				});
			}
		}
	}

	if (opts.rememberSelection !== undefined) {
		await db
			.update(schema.quickLogs)
			.set(
				opts.rememberSelection
					? { rememberAlso: true, lastCompanionIds: JSON.stringify(targets) }
					: { rememberAlso: false }
			)
			.where(eq(schema.quickLogs.id, quickLog.id));
	}

	return { ok: true, run, ids: run.eventIds };
}
