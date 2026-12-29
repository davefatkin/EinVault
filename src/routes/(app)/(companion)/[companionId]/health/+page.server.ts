import { fail, redirect } from '@sveltejs/kit';
import type { PageServerLoad, Actions, RequestEvent } from './$types';
import { t } from '#lib/i18n/index.js';
import { db, schema } from '#lib/server/db/index.js';
import { eq, and } from 'drizzle-orm';
import { reminderPrefillUrl } from '#lib/health.js';
import { createHealthEvent, parseHealthEventForm } from '#lib/server/health.js';
import { createWeightEntry, parseWeightForm } from '#lib/server/weight.js';
import { getJournalDatesByEvent, deleteHealthEvent } from '#lib/server/journal-links.js';
import { listOpenIncidents } from '#lib/server/incidents.js';
import { incidentPath } from '#lib/incidents.js';
import {
	linkToIncident,
	unlinkFromIncident,
	listIncidentLinksByEvent
} from '#lib/server/incident-links.js';
import { checkIncidentWrite } from '#lib/server/permissions.js';
import { listAttachableDocuments } from '#lib/server/journal-day-items.js';
import { costsOnHealthEvents } from '#lib/server/recorded-costs.js';
import { UPLOAD_MAX_MB } from '#lib/server/env.js';
import { localDateISO } from '#lib/date.js';

// Incidents have their own page. Old ?detailHealth= links (journal chips,
// search hits), ?edit= links (dashboard detail modal) and ?incidentUpdate=
// search hits land there, but only for an incident of this companion.
async function incidentRedirect(companionId: string, url: URL): Promise<string | null> {
	const healthId = url.searchParams.get('detailHealth') ?? url.searchParams.get('edit');
	if (healthId) {
		const ev = await db.query.healthEvents.findFirst({
			where: and(
				eq(schema.healthEvents.id, healthId),
				eq(schema.healthEvents.companionId, companionId),
				eq(schema.healthEvents.type, 'incident')
			),
			columns: { id: true }
		});
		if (ev) return incidentPath(companionId, ev.id);
	}
	const updateId = url.searchParams.get('incidentUpdate');
	if (updateId) {
		const update = await db.query.healthEventUpdates.findFirst({
			where: eq(schema.healthEventUpdates.id, updateId),
			columns: { id: true },
			with: { healthEvent: { columns: { id: true, companionId: true, type: true } } }
		});
		const ev = update?.healthEvent;
		if (ev && ev.companionId === companionId && ev.type === 'incident') {
			return `${incidentPath(companionId, ev.id)}#update-${update.id}`;
		}
	}
	return null;
}

export const load: PageServerLoad = async ({ params, locals, parent, url }) => {
	if (!locals.user) redirect(302, '/auth/login');
	// The route guard keeps caretakers out already; costs are for owners only.
	if (locals.user.role === 'caretaker') redirect(302, '/care');
	const { companion } = await parent();
	const to = await incidentRedirect(params.companionId, url);
	if (to) redirect(303, to);

	const [
		healthEvents,
		weightEntries,
		linkedDocuments,
		openIncidents,
		incidentLinksByEvent,
		attachableDocuments
	] = await Promise.all([
		db.query.healthEvents.findMany({
			where: eq(schema.healthEvents.companionId, params.companionId),
			orderBy: (h, { desc }) => [desc(h.occurredAt)],
			with: { logger: { columns: { displayName: true } } }
		}),
		db.query.weightEntries.findMany({
			where: eq(schema.weightEntries.companionId, params.companionId),
			orderBy: (w, { desc }) => [desc(w.recordedAt)],
			with: { logger: { columns: { displayName: true } } }
		}),
		db.query.documents.findMany({
			where: eq(schema.documents.companionId, params.companionId),
			columns: { id: true, title: true, healthEventId: true, filename: true, mimeType: true }
		}),
		listOpenIncidents([params.companionId]),
		listIncidentLinksByEvent(params.companionId),
		companion.isActive === false ? [] : listAttachableDocuments(params.companionId)
	]);

	const eventIds = healthEvents.map((e) => e.id);
	const journalDates = await getJournalDatesByEvent(params.companionId, eventIds);
	const journalDatesByEvent = Object.fromEntries(journalDates);

	return {
		companion,
		healthEvents,
		weightEntries,
		linkedDocuments,
		journalDatesByEvent,
		costsByEvent: await costsOnHealthEvents(params.companionId, eventIds),
		openIncidents,
		incidentLinksByEvent,
		attachableDocuments,
		uploadMaxMb: UPLOAD_MAX_MB
	};
};

// Link or unlink one health event and one incident from the event's modal.
// The incident permission check covers the role, so caretakers get 403.
async function incidentLink(
	{ request, params, locals }: RequestEvent,
	apply: (incidentId: string, healthEventId: string) => Promise<boolean>
) {
	const data = await request.formData();
	const incidentId = String(data.get('incidentId') ?? '');
	const healthEventId = String(data.get('healthEventId') ?? '');
	const check = await checkIncidentWrite(locals.user, params.companionId, incidentId, 'link');
	if (!check.ok) return fail(check.status, { healthError: t(locals.locale, check.key) });
	if (!(await apply(check.incident.id, healthEventId)))
		return fail(404, { healthError: t(locals.locale, 'error.eventNotFound') });
	return { incidentLinkSuccess: true };
}

export const actions: Actions = {
	linkIncident: (event) =>
		incidentLink(
			event,
			async (incidentId, eventId) =>
				(await linkToIncident(event.params.companionId, incidentId, eventId)) === 'linked'
		),

	unlinkIncident: (event) =>
		incidentLink(event, (incidentId, eventId) =>
			unlinkFromIncident(event.params.companionId, incidentId, eventId)
		),

	addHealth: async ({ request, params, locals }) => {
		if (!locals.user) return fail(401, { healthError: t(locals.locale, 'error.unauthorized') });
		const data = await request.formData();
		const parsed = parseHealthEventForm(data, locals.locale);
		if (!parsed.ok) return fail(400, { healthError: parsed.message });

		const healthEventId = await createHealthEvent(
			params.companionId,
			parsed.value,
			locals.user.id,
			String(data.get('reminderId') ?? '').trim() || null
		);
		const { type, title, notes } = parsed.value;
		const reminderUrl =
			data.get('andReminder') === '1'
				? reminderPrefillUrl(params.companionId, type, title, notes)
				: null;
		return { healthEventId, day: localDateISO(parsed.value.occurredAt), reminderUrl };
	},

	addWeight: async ({ request, params, locals }) => {
		if (!locals.user) return fail(401, { weightError: t(locals.locale, 'error.unauthorized') });
		const data = await request.formData();
		const companion = await db.query.companions.findFirst({
			where: eq(schema.companions.id, params.companionId),
			columns: { weightUnit: true }
		});
		const parsed = parseWeightForm(data, companion?.weightUnit ?? 'lbs', locals.locale);
		if (!parsed.ok) return fail(400, { weightError: parsed.message });

		await createWeightEntry(params.companionId, parsed.value, locals.user.id);
		return { weightSuccess: true };
	},

	updateHealth: async ({ request, params, locals }) => {
		if (!locals.user) return fail(401, { healthError: t(locals.locale, 'error.unauthorized') });
		const data = await request.formData();
		const id = String(data.get('id') ?? '');
		if (!id) return fail(400, { healthError: t(locals.locale, 'error.missingId') });
		const parsed = parseHealthEventForm(data, locals.locale);
		if (!parsed.ok) return fail(400, { healthError: parsed.message });

		const existing = await db.query.healthEvents.findFirst({
			where: and(
				eq(schema.healthEvents.id, id),
				eq(schema.healthEvents.companionId, params.companionId)
			),
			columns: { id: true, type: true }
		});
		if (!existing) return fail(404, { healthError: t(locals.locale, 'error.eventNotFound') });
		if (existing.type === 'incident' || parsed.value.type === 'incident')
			return fail(400, { healthError: t(locals.locale, 'error.incidentTypeChange') });

		await db.update(schema.healthEvents).set(parsed.value).where(eq(schema.healthEvents.id, id));

		return { updateHealthSuccess: true, day: localDateISO(parsed.value.occurredAt) };
	},

	deleteHealth: async ({ request, params, locals }) => {
		if (!locals.user) return fail(401, { healthError: t(locals.locale, 'error.unauthorized') });
		const data = await request.formData();
		const id = String(data.get('id') ?? '');
		if (!id) return fail(400, { healthError: t(locals.locale, 'error.missingId') });

		const existing = await db.query.healthEvents.findFirst({
			where: and(
				eq(schema.healthEvents.id, id),
				eq(schema.healthEvents.companionId, params.companionId)
			),
			columns: { id: true }
		});
		if (!existing) return fail(404, { healthError: t(locals.locale, 'error.eventNotFound') });

		await deleteHealthEvent(params.companionId, id);
		return { deleteHealthSuccess: true };
	},

	updateWeight: async ({ request, params, locals }) => {
		if (!locals.user) return fail(401, { weightError: t(locals.locale, 'error.unauthorized') });
		const data = await request.formData();
		const id = String(data.get('id') ?? '');
		if (!id) return fail(400, { weightError: t(locals.locale, 'error.missingId') });

		const existing = await db.query.weightEntries.findFirst({
			where: and(
				eq(schema.weightEntries.id, id),
				eq(schema.weightEntries.companionId, params.companionId)
			),
			columns: { id: true, unit: true }
		});
		if (!existing) return fail(404, { weightError: t(locals.locale, 'error.entryNotFound') });

		const parsed = parseWeightForm(data, existing.unit, locals.locale);
		if (!parsed.ok) return fail(400, { weightError: parsed.message });

		await db.update(schema.weightEntries).set(parsed.value).where(eq(schema.weightEntries.id, id));

		return { updateWeightSuccess: true };
	},

	deleteWeight: async ({ request, params, locals }) => {
		if (!locals.user) return fail(401, { weightError: t(locals.locale, 'error.unauthorized') });
		const data = await request.formData();
		const id = String(data.get('id') ?? '');
		if (!id) return fail(400, { weightError: t(locals.locale, 'error.missingId') });

		const existing = await db.query.weightEntries.findFirst({
			where: and(
				eq(schema.weightEntries.id, id),
				eq(schema.weightEntries.companionId, params.companionId)
			),
			columns: { id: true }
		});
		if (!existing) return fail(404, { weightError: t(locals.locale, 'error.entryNotFound') });

		await db.delete(schema.weightEntries).where(eq(schema.weightEntries.id, id));
		return { deleteWeightSuccess: true };
	}
};
