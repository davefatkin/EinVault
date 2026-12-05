import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { and, count, desc, eq, isNotNull, max } from 'drizzle-orm';
import { db, schema } from '#lib/server/db/index.js';
import {
	createCustomActivity,
	listCustomActivities,
	parseCustomActivityForm
} from '#lib/server/custom-activities.js';
import { t } from '#lib/i18n/index.js';

const PAGE_SIZE = 20;

export const load: PageServerLoad = async ({ url }) => {
	const requestedPage = Number.parseInt(url.searchParams.get('page') ?? '1', 10);
	const page = Number.isInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
	const [activities, summaries, links, documents, totalRows] = await Promise.all([
		listCustomActivities(),
		db
			.select({
				customActivityId: schema.dailyEvents.customActivityId,
				logCount: count(),
				lastLoggedAt: max(schema.dailyEvents.loggedAt)
			})
			.from(schema.dailyEvents)
			.where(isNotNull(schema.dailyEvents.customActivityId))
			.groupBy(schema.dailyEvents.customActivityId),
		db.query.customActivityDocuments.findMany({
			with: {
				document: {
					columns: { id: true, title: true, filename: true, provider: true, companionId: true },
					with: { companion: { columns: { id: true, name: true } } }
				}
			}
		}),
		db.query.documents.findMany({
			columns: { id: true, title: true, filename: true, provider: true, companionId: true },
			with: { companion: { columns: { id: true, name: true } } },
			orderBy: (document, { desc }) => [desc(document.createdAt)]
		}),
		db
			.select({ count: count() })
			.from(schema.dailyEvents)
			.where(
				and(eq(schema.dailyEvents.type, 'other'), isNotNull(schema.dailyEvents.customActivityId))
			)
	]);

	const summaryById = new Map(summaries.map((summary) => [summary.customActivityId, summary]));
	const linksByActivity = new Map<string, typeof links>();
	for (const link of links) {
		const list = linksByActivity.get(link.customActivityId) ?? [];
		list.push(link);
		linksByActivity.set(link.customActivityId, list);
	}

	const pageCount = Math.max(1, Math.ceil(totalRows[0].count / PAGE_SIZE));
	const currentPage = Math.min(page, pageCount);
	const logs = await db.query.dailyEvents.findMany({
		where: and(
			eq(schema.dailyEvents.type, 'other'),
			isNotNull(schema.dailyEvents.customActivityId)
		),
		orderBy: (event, { desc }) => [desc(event.loggedAt), desc(event.createdAt)],
		limit: PAGE_SIZE,
		offset: (currentPage - 1) * PAGE_SIZE,
		with: {
			customActivity: { columns: { name: true } },
			companion: { columns: { id: true, name: true } },
			logger: { columns: { displayName: true } }
		}
	});

	return {
		activities: activities.map((activity) => ({
			...activity,
			logCount: summaryById.get(activity.id)?.logCount ?? 0,
			lastLoggedAt: summaryById.get(activity.id)?.lastLoggedAt ?? null,
			documents: linksByActivity.get(activity.id)?.map((link) => link.document) ?? []
		})),
		documents,
		logs,
		page: currentPage,
		pageCount,
		totalLogs: totalRows[0].count
	};
};

export const actions: Actions = {
	create: async ({ request, locals }) => {
		if (!locals.user) redirect(302, '/auth/login');
		if (locals.user.role !== 'admin')
			return fail(403, { error: t(locals.locale, 'error.forbidden') });

		const data = await request.formData();
		const parsed = parseCustomActivityForm(data);
		if (!parsed.ok)
			return fail(400, { error: t(locals.locale, `page.activities.${parsed.error}`) });
		const { name, description, links, whereToDo } = parsed.value;

		const duplicate = await db.query.customActivities.findFirst({
			where: eq(schema.customActivities.name, name)
		});
		if (duplicate) return fail(400, { error: t(locals.locale, 'page.activities.duplicate') });

		const activity = await createCustomActivity(locals.user.id, {
			name,
			description,
			links,
			whereToDo
		});
		return { success: true, activityId: activity.id };
	},
	update: async ({ request, locals }) => {
		if (!locals.user) redirect(302, '/auth/login');
		if (locals.user.role !== 'admin')
			return fail(403, { error: t(locals.locale, 'error.forbidden') });
		const data = await request.formData();
		const id = String(data.get('id') ?? '').trim();
		const rawName = String(data.get('name') ?? '').trim();
		if (!id || !rawName)
			return fail(400, { error: t(locals.locale, 'page.activities.nameRequired') });
		const parsed = parseCustomActivityForm(data);
		if (!parsed.ok)
			return fail(400, { error: t(locals.locale, `page.activities.${parsed.error}`) });
		const { name, description, links, whereToDo } = parsed.value;

		const [activity, duplicate] = await Promise.all([
			db.query.customActivities.findFirst({ where: eq(schema.customActivities.id, id) }),
			db.query.customActivities.findFirst({ where: eq(schema.customActivities.name, name) })
		]);
		if (!activity) return fail(404, { error: t(locals.locale, 'page.activities.notFound') });
		if (duplicate && duplicate.id !== id)
			return fail(400, { error: t(locals.locale, 'page.activities.duplicate') });

		await db
			.update(schema.customActivities)
			.set({ name, description, links, whereToDo, updatedAt: new Date() })
			.where(eq(schema.customActivities.id, id));
		return { success: true };
	},
	archive: async ({ request, locals }) => {
		if (!locals.user) redirect(302, '/auth/login');
		if (locals.user.role !== 'admin')
			return fail(403, { error: t(locals.locale, 'error.forbidden') });
		const id = String((await request.formData()).get('id') ?? '').trim();
		if (!id) return fail(404, { error: t(locals.locale, 'page.activities.notFound') });
		await db
			.update(schema.customActivities)
			.set({ archivedAt: new Date(), updatedAt: new Date() })
			.where(eq(schema.customActivities.id, id));
		return { success: true };
	},
	linkDocument: async ({ request, locals }) => {
		if (!locals.user) redirect(302, '/auth/login');
		if (locals.user.role !== 'admin')
			return fail(403, { error: t(locals.locale, 'error.forbidden') });
		const data = await request.formData();
		const customActivityId = String(data.get('customActivityId') ?? '').trim();
		const documentId = String(data.get('documentId') ?? '').trim();
		if (!customActivityId || !documentId)
			return fail(400, { error: t(locals.locale, 'page.activities.documentRequired') });
		const [activity, document] = await Promise.all([
			db.query.customActivities.findFirst({
				where: eq(schema.customActivities.id, customActivityId)
			}),
			db.query.documents.findFirst({ where: eq(schema.documents.id, documentId) })
		]);
		if (!activity || !document)
			return fail(404, { error: t(locals.locale, 'page.activities.documentNotFound') });
		const existing = await db.query.customActivityDocuments.findFirst({
			where: and(
				eq(schema.customActivityDocuments.customActivityId, customActivityId),
				eq(schema.customActivityDocuments.documentId, documentId)
			)
		});
		if (!existing)
			await db.insert(schema.customActivityDocuments).values({ customActivityId, documentId });
		return { success: true };
	},
	unlinkDocument: async ({ request, locals }) => {
		if (!locals.user) redirect(302, '/auth/login');
		if (locals.user.role !== 'admin')
			return fail(403, { error: t(locals.locale, 'error.forbidden') });
		const data = await request.formData();
		const customActivityId = String(data.get('customActivityId') ?? '').trim();
		const documentId = String(data.get('documentId') ?? '').trim();
		await db
			.delete(schema.customActivityDocuments)
			.where(
				and(
					eq(schema.customActivityDocuments.customActivityId, customActivityId),
					eq(schema.customActivityDocuments.documentId, documentId)
				)
			);
		return { success: true };
	}
};
