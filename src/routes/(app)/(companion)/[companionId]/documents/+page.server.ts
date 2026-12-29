import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { db, schema } from '#lib/server/db/index.js';
import { and, eq, inArray } from 'drizzle-orm';
import { UPLOAD_MAX_MB } from '#lib/server/env.js';
import { costsOnDocuments } from '#lib/server/recorded-costs.js';

export const load: PageServerLoad = async ({ params, locals, parent }) => {
	if (!locals.user) redirect(302, '/auth/login');
	// Documents are owner-private; caretakers never reach this route group,
	// but a defense-in-depth redirect costs nothing.
	if (locals.user.role === 'caretaker') redirect(302, '/care');
	const { companion } = await parent();

	const [documents, healthEvents] = await Promise.all([
		db.query.documents.findMany({
			where: eq(schema.documents.companionId, params.companionId),
			orderBy: (d, { desc }) => [desc(d.createdAt)],
			with: {
				healthEvent: { columns: { id: true, title: true } },
				uploader: { columns: { displayName: true } }
			}
		}),
		db.query.healthEvents.findMany({
			where: eq(schema.healthEvents.companionId, params.companionId),
			orderBy: (h, { desc }) => [desc(h.occurredAt)],
			columns: { id: true, title: true, type: true, occurredAt: true }
		})
	]);

	const costsByDocument = await costsOnDocuments(
		params.companionId,
		documents.map((d) => d.id)
	);
	const listed = new Set(
		Object.values(costsByDocument)
			.flat()
			.map((c) => c.key)
	);

	// Receipts recorded with a supply purchase link back to that supply, while
	// the supply is still linked to this pet (its page 404s otherwise). A
	// purchase already listed as a cost is left out.
	const purchaseByDocument: Record<string, { supplyId: string; supplyName: string }> = {};
	if (documents.length > 0) {
		const purchases = db
			.select({
				id: schema.supplyEvents.id,
				documentId: schema.supplyEvents.documentId,
				supplyId: schema.supplies.id,
				supplyName: schema.supplies.name
			})
			.from(schema.supplyEvents)
			.innerJoin(schema.supplies, eq(schema.supplies.id, schema.supplyEvents.supplyId))
			.innerJoin(
				schema.supplyCompanions,
				and(
					eq(schema.supplyCompanions.supplyId, schema.supplies.id),
					eq(schema.supplyCompanions.companionId, params.companionId)
				)
			)
			.where(
				inArray(
					schema.supplyEvents.documentId,
					documents.map((d) => d.id)
				)
			)
			.all();
		for (const p of purchases) {
			if (p.documentId && !listed.has(`supply:${p.id}`)) {
				purchaseByDocument[p.documentId] ??= { supplyId: p.supplyId, supplyName: p.supplyName };
			}
		}
	}

	return {
		companion,
		documents,
		healthEvents,
		costsByDocument,
		purchaseByDocument,
		uploadMaxMb: UPLOAD_MAX_MB
	};
};
