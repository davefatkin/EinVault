import { fail, type Action, type RequestEvent } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { t, type Locale } from '#lib/i18n/index.js';
import { db, schema } from '#lib/server/db/index.js';
import { getMedication, logDose } from '#lib/server/medications.js';
import type { MedicationFormValues } from '#lib/medications.js';
import { undoDoseEffects } from '#lib/server/undo.js';

type Locals = RequestEvent['locals'];

/**
 * Owner pages only: the route guard checks the group, this checks the role
 * and the companion. Actions run before the layout load that 404s an unknown
 * companion, and an archived companion is read-only.
 */
export async function ownerOnly(locals: Locals, companionId: string) {
	if (!locals.user) return fail(401, { error: t(locals.locale, 'error.unauthorized') });
	if (locals.user.role === 'caretaker')
		return fail(403, { error: t(locals.locale, 'error.forbidden') });
	const companion = await db.query.companions.findFirst({
		where: eq(schema.companions.id, companionId),
		columns: { isActive: true }
	});
	if (!companion) return fail(404, { error: t(locals.locale, 'error.companionNotFound') });
	if (!companion.isActive) return fail(403, { error: t(locals.locale, 'error.forbidden') });
	return null;
}

type DoseOutcome = Awaited<ReturnType<typeof logDose>>;

/** The form failure for a dose logDose refused. */
export function doseRefusal(outcome: Extract<DoseOutcome, string>, locale: Locale) {
	if (outcome === 'notFound') return fail(404, { error: t(locale, 'error.medicationNotFound') });
	if (outcome === 'ended') return fail(400, { error: t(locale, 'error.medicationEnded') });
	if (outcome === 'beforeStart')
		return fail(400, { error: t(locale, 'error.medicationNotStarted') });
	return fail(400, { error: t(locale, 'error.doseInFuture') });
}

/** What a "Given" returns: the refusal, or the dose it wrote so it can be undone. */
export function givenResult(name: string, outcome: DoseOutcome, locale: Locale) {
	if (typeof outcome === 'string') return doseRefusal(outcome, locale);
	return {
		doseLogged: name,
		doseId: outcome.doseId,
		completedReminderId: outcome.completedReminderId
	};
}

/** "Given" on the owner medication pages. logDose isn't companion-scoped, so check first. */
export const givenAction: Action<{ companionId: string }> = async ({ request, params, locals }) => {
	const denied = await ownerOnly(locals, params.companionId);
	if (denied) return denied;
	const data = await request.formData();
	const id = String(data.get('id') ?? '');
	const medication = id ? await getMedication(params.companionId, id) : undefined;
	if (!medication) return fail(404, { error: t(locals.locale, 'error.medicationNotFound') });
	return givenResult(medication.name, await logDose(medication.id, locals.user!), locals.locale);
};

/**
 * Undo a "Given" from this companion's page (fields `doseId`,
 * `completedReminderId`). Only the user's own dose within the grace period
 * is undone; one already gone is a success with nothing to do.
 */
export async function handleUndoDose(
	user: { id: string },
	companionId: string,
	data: FormData,
	locale: Locale
) {
	const doseId = String(data.get('doseId') ?? '').trim();
	if (!doseId) return fail(400, { error: t(locale, 'error.missingId') });
	const completedReminderId = String(data.get('completedReminderId') ?? '').trim() || null;
	const owner = db
		.select({ companionId: schema.medications.companionId })
		.from(schema.medicationDoses)
		.innerJoin(schema.medications, eq(schema.medications.id, schema.medicationDoses.medicationId))
		.where(eq(schema.medicationDoses.id, doseId))
		.get();
	if (owner && owner.companionId !== companionId)
		return fail(404, { error: t(locale, 'error.doseNotFound') });
	return { doseUndone: undoDoseEffects(user, { doseId, completedReminderId }) };
}

/** "Undo" for a "Given" on the owner pages. */
export const undoDoseAction: Action<{ companionId: string }> = async ({
	request,
	params,
	locals
}) => {
	const denied = await ownerOnly(locals, params.companionId);
	if (denied) return denied;
	return handleUndoDose(locals.user!, params.companionId, await request.formData(), locals.locale);
};

/** What was typed, so a failed save re-renders the form with it. */
export function medicationFormValues(data: FormData): MedicationFormValues {
	const field = (name: string) => String(data.get(name) ?? '');
	return {
		name: field('name'),
		dose: field('dose'),
		instructions: field('instructions'),
		startedOn: field('startedOn'),
		endedOn: field('endedOn'),
		supplyId: field('supplyId'),
		doseUnits: field('doseUnits')
	};
}
