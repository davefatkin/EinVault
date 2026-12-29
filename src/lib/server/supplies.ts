import {
	and,
	asc,
	desc,
	eq,
	exists,
	getTableColumns,
	gt,
	inArray,
	isNull,
	notInArray,
	sql
} from 'drizzle-orm';
import { db, schema } from '#lib/server/db/index.js';
import { generateId } from '#lib/server/utils.js';
import { getAppSettings } from '#lib/server/app-settings.js';
import { exceedsLen, isValidDate, parseIdArray } from '#lib/server/validation.js';
import { medicationActiveSql } from '#lib/server/medication-sql.js';
import { insertExpense } from '#lib/server/expenses.js';
import { MAX_MERCHANT_LEN } from '#lib/spending.js';
import { EXPENSE_CATEGORIES, type ExpenseCategory } from '#lib/activityTypes.js';
import type { Tx } from '#lib/server/db/tx.js';
import { t, type Locale, type MessageKey } from '#lib/i18n/index.js';
import { addDaysYmd, localDateISO, parseYmd } from '#lib/date.js';
import { parseLeadDays, validateLeadDays } from '#lib/reminderLeadTimes.js';
import { MAX_NOTE_LEN } from '#lib/textLimits.js';
import { isMedicationActive, type MedicationSupplyOption } from '#lib/medications.js';
import {
	dailyUse,
	MAX_LASTS_DAYS,
	MAX_PRODUCT_REF_LEN,
	MAX_PURCHASE_UNITS,
	MAX_SUPPLY_NAME_LEN,
	MAX_SUPPLY_QUANTITY,
	MAX_SUPPLY_UNIT_LEN,
	projectRunOut,
	supplyAttention,
	type SupplyEventView,
	type SupplyKind,
	type SupplySummary
} from '#lib/supplies.js';

export interface SupplyInput {
	name: string;
	kind: SupplyKind;
	/** Where its costs are counted on the Spending page. */
	category: ExpenseCategory;
	/** Counted only. */
	unit: string | null;
	/** Counted, create only: written as the first purchase when above 0. */
	startingQuantity: number | null;
	/**
	 * Create only, the first purchase's date. Duration: written as the first
	 * purchase. Counted: when the starting quantity was bought (today when null).
	 */
	firstPurchaseDate: string | null;
	/** Duration, create only: units in the first purchase (null is 1). */
	firstPurchaseUnits: number | null;
	/** Duration only, 1-365. */
	lastsDays: number | null;
	expiresOn: string | null;
	alertsEnabled: boolean;
	/** Canonical lead lists; null when every chip is cleared (that warning is off). */
	runOutLeadDays: string | null;
	expiryLeadDays: string | null;
	/** Counted only. */
	lowStockAt: number | null;
	notes: string | null;
}

/**
 * A quantity or delta rounded to 6 decimals, so tenths add up exactly and no
 * 1e-17 residue is left behind. Never -0.
 */
function roundQuantity(x: number): number {
	const r = Math.round(x * 1e6) / 1e6;
	return r === 0 ? 0 : r;
}

/**
 * Applies `delta` at `before`, clamped so the quantity never drops below 0.
 * Both results are rounded, and `applied` is exactly `after - before`, so
 * reversing it restores `before`.
 */
function applyDelta(before: number, delta: number): { after: number; applied: number } {
	const from = roundQuantity(before);
	const after = Math.max(0, roundQuantity(from + delta));
	return { after, applied: roundQuantity(after - from) };
}

/**
 * Stock side of writing a dose row, in the dose's transaction. A no-op unless
 * the medication draws from a counted supply. Records a use event (even when
 * nothing was left to subtract) with the delta actually applied. Never
 * changes `stock_version`.
 */
export function applyDoseStock(
	tx: Tx,
	dose: { id: string; medicationId: string; givenAt: Date; givenBy: string | null }
): void {
	const row = tx
		.select({
			companionId: schema.medications.companionId,
			doseUnits: schema.medications.doseUnits,
			supplyId: schema.supplies.id,
			kind: schema.supplies.kind,
			quantity: schema.supplies.quantity
		})
		.from(schema.medications)
		.innerJoin(schema.supplies, eq(schema.supplies.id, schema.medications.supplyId))
		.where(eq(schema.medications.id, dose.medicationId))
		.get();
	if (!row || row.kind !== 'counted') return;
	const { after, applied } = applyDelta(row.quantity ?? 0, -row.doseUnits);
	tx.update(schema.supplies)
		.set({ quantity: after })
		.where(eq(schema.supplies.id, row.supplyId))
		.run();
	tx.insert(schema.supplyEvents)
		.values({
			id: generateId(15),
			supplyId: row.supplyId,
			type: 'use',
			at: dose.givenAt,
			quantityDelta: applied,
			doseId: dose.id,
			companionId: row.companionId,
			createdBy: dose.givenBy
		})
		.run();
}

/**
 * Stock side of deleting dose rows through app code, in the delete's
 * transaction, before the doses go: reverses each linked use event's applied
 * delta (clamped at 0) and deletes the event. Cascade deletes don't come
 * through here, so their use events stay.
 */
export function restoreDoseStock(tx: Tx, doseIds: string[]): void {
	if (doseIds.length === 0) return;
	const uses = tx
		.select({
			id: schema.supplyEvents.id,
			supplyId: schema.supplyEvents.supplyId,
			quantityDelta: schema.supplyEvents.quantityDelta
		})
		.from(schema.supplyEvents)
		.where(and(inArray(schema.supplyEvents.doseId, doseIds), eq(schema.supplyEvents.type, 'use')))
		.all();
	if (uses.length === 0) return;
	for (const u of uses) reverseDelta(tx, u.supplyId, u.quantityDelta);
	tx.delete(schema.supplyEvents)
		.where(
			inArray(
				schema.supplyEvents.id,
				uses.map((u) => u.id)
			)
		)
		.run();
}

function reverseDelta(tx: Tx, supplyId: string, delta: number | null) {
	tx.update(schema.supplies)
		.set({
			quantity: sql`max(0, round(coalesce(${schema.supplies.quantity}, 0) - ${delta ?? 0}, 6))`
		})
		.where(eq(schema.supplies.id, supplyId))
		.run();
}

/**
 * Replay a duration supply's purchases (oldest first) into its current stock
 * window: the start date and the units bought in it. Purchases are summed per
 * day first (a day counts as an add if any of its purchases is flagged
 * `addsToStock`). An add day joins the window while the stock still lasts
 * (before start + units * lastsDays); anything else starts a new one.
 */
export function replayDurationStock(
	purchases: { date: string; units: number; addsToStock: boolean }[],
	lastsDays: number | null
): { stockedOn: string | null; stockedUnits: number } {
	// Fold by date first so same-day purchases add up whatever their order or
	// flags; the day stacks if any of its purchases asked to.
	const days: { date: string; units: number; adds: boolean }[] = [];
	for (const p of purchases) {
		const last = days[days.length - 1];
		if (last && last.date === p.date) {
			last.units += p.units;
			last.adds ||= p.addsToStock;
		} else days.push({ date: p.date, units: p.units, adds: p.addsToStock });
	}
	let start: string | null = null;
	let units = 0;
	for (const d of days) {
		if (
			d.adds &&
			start !== null &&
			lastsDays !== null &&
			d.date < addDaysYmd(start, units * lastsDays)
		)
			units += d.units;
		else {
			start = d.date;
			units = d.units;
		}
	}
	return { stockedOn: start, stockedUnits: start === null ? 1 : units };
}

/** Recompute a duration supply's stock window from its purchase history. */
function restockDuration(tx: Tx, supplyId: string): void {
	const supply = tx
		.select({ lastsDays: schema.supplies.lastsDays })
		.from(schema.supplies)
		.where(eq(schema.supplies.id, supplyId))
		.get();
	if (!supply) return;
	const rows = tx
		.select({
			at: schema.supplyEvents.at,
			quantityDelta: schema.supplyEvents.quantityDelta,
			addsToStock: schema.supplyEvents.addsToStock
		})
		.from(schema.supplyEvents)
		.where(
			and(eq(schema.supplyEvents.supplyId, supplyId), eq(schema.supplyEvents.type, 'purchase'))
		)
		.orderBy(asc(schema.supplyEvents.at), sql`rowid`)
		.all();
	const replayed = replayDurationStock(
		rows.map((r) => ({
			date: localDateISO(r.at),
			units: r.quantityDelta ?? 1,
			addsToStock: r.addsToStock
		})),
		supply.lastsDays
	);
	tx.update(schema.supplies).set(replayed).where(eq(schema.supplies.id, supplyId)).run();
}

/** A purchase made today is stamped now; an earlier one at local noon of its day. */
function purchaseAt(date: string, now: Date): Date {
	if (date === localDateISO(now)) return now;
	const p = parseYmd(date);
	if (!p) throw new Error(`Invalid purchase date: ${date}`);
	return new Date(p.y, p.m - 1, p.d, 12, 0, 0);
}

export function linkedCompanionIds(tx: Tx | typeof db, supplyId: string): string[] {
	return tx
		.select({ id: schema.supplyCompanions.companionId })
		.from(schema.supplyCompanions)
		.where(eq(schema.supplyCompanions.supplyId, supplyId))
		.all()
		.map((r) => r.id);
}

/**
 * The pets a purchase made on `date` was for: the linked ones that are active
 * or were archived no earlier than that day, or every linked pet when that
 * leaves nobody. The archive form stores the chosen date as UTC midnight, so
 * the archive day is read in UTC; the local day is the one before west of
 * Greenwich.
 */
function purchasePetIds(tx: Tx, supplyId: string, date: string): string[] {
	const linked = tx
		.select({
			id: schema.companions.id,
			isActive: schema.companions.isActive,
			archivedAt: schema.companions.archivedAt
		})
		.from(schema.supplyCompanions)
		.innerJoin(schema.companions, eq(schema.companions.id, schema.supplyCompanions.companionId))
		.where(eq(schema.supplyCompanions.supplyId, supplyId))
		.all();
	const present = linked.filter(
		(c) => c.isActive || (c.archivedAt !== null && c.archivedAt.toISOString().slice(0, 10) >= date)
	);
	return (present.length > 0 ? present : linked).map((c) => c.id);
}

export interface PurchaseStore {
	merchant: string | null;
	productRef: string | null;
}

/** A purchase form's `merchant` and `productRef`, trimmed; blank is null. */
export function parsePurchaseStore(
	data: FormData
):
	| { ok: true; value: PurchaseStore }
	| { ok: false; error: MessageKey; vars?: Record<string, string | number> } {
	const text = (key: string) => String(data.get(key) ?? '').trim();
	const merchant = text('merchant');
	if (exceedsLen(merchant, MAX_MERCHANT_LEN))
		return { ok: false, error: 'error.expenseMerchantTooLong', vars: { max: MAX_MERCHANT_LEN } };
	const productRef = text('productRef');
	if (exceedsLen(productRef, MAX_PRODUCT_REF_LEN))
		return { ok: false, error: 'error.productRefTooLong', vars: { max: MAX_PRODUCT_REF_LEN } };
	return { ok: true, value: { merchant: merchant || null, productRef: productRef || null } };
}

/**
 * The newest purchase's store and reference, or null without a purchase. Its
 * own query, because a supply used daily can have that purchase further back
 * than the history goes.
 */
export async function lastPurchaseStore(supplyId: string): Promise<PurchaseStore | null> {
	const [row] = await db
		.select({
			merchant: schema.supplyEvents.merchant,
			productRef: schema.supplyEvents.productRef
		})
		.from(schema.supplyEvents)
		.where(
			and(eq(schema.supplyEvents.supplyId, supplyId), eq(schema.supplyEvents.type, 'purchase'))
		)
		.orderBy(desc(schema.supplyEvents.at), desc(sql`${schema.supplyEvents}.rowid`))
		.limit(1);
	return row ?? null;
}

/**
 * Log a purchase in the caller's transaction (so a receipt row can share it)
 * and return the event id. Counted: quantity += p.quantity. Duration:
 * `p.quantity` is the units bought (null is 1) and the stock window is
 * replayed from the purchases, so a backfilled older purchase leaves it;
 * `p.addsToStock` stacks it on stock still left. Both: a given expiry
 * replaces `expires_on`, and the stock version changes. The currency is
 * stored only alongside a cost. The pets it was for are recorded, so linking
 * another pet later leaves it alone. Callers validate the fields (date not in the
 * future, quantity > 0).
 */
export function logPurchase(
	tx: Tx,
	supplyId: string,
	p: {
		date: string;
		quantity: number | null;
		/** Duration only: stack on stock still left instead of resetting it. */
		addsToStock: boolean;
		costMinor: number | null;
		currency: string;
		expiresOn: string | null;
		documentId: string | null;
		companionId: string | null;
		note: string | null;
		merchant: string | null;
		productRef: string | null;
	},
	actorId: string,
	now: Date = new Date()
): string {
	const supply = tx
		.select({ kind: schema.supplies.kind, quantity: schema.supplies.quantity })
		.from(schema.supplies)
		.where(eq(schema.supplies.id, supplyId))
		.get();
	if (!supply) throw new Error(`Supply not found: ${supplyId}`);
	const counted = supply.kind === 'counted';
	const stock = counted ? applyDelta(supply.quantity ?? 0, p.quantity ?? 0) : null;

	const id = generateId(15);
	tx.insert(schema.supplyEvents)
		.values({
			id,
			supplyId,
			type: 'purchase',
			at: purchaseAt(p.date, now),
			quantityDelta: stock ? stock.applied : (p.quantity ?? 1),
			addsToStock: !counted && p.addsToStock,
			companionId: p.companionId,
			costMinor: p.costMinor,
			currency: p.costMinor === null ? null : p.currency,
			documentId: p.documentId,
			note: p.note,
			merchant: p.merchant,
			productRef: p.productRef,
			createdBy: actorId
		})
		.run();
	const petIds = purchasePetIds(tx, supplyId, p.date);
	if (petIds.length > 0)
		tx.insert(schema.supplyPurchaseCompanions)
			.values(petIds.map((companionId) => ({ eventId: id, companionId })))
			.run();
	tx.update(schema.supplies)
		.set({
			...(stock ? { quantity: stock.after } : {}),
			...(p.expiresOn ? { expiresOn: p.expiresOn } : {}),
			stockVersion: generateId(15)
		})
		.where(eq(schema.supplies.id, supplyId))
		.run();
	if (!counted) restockDuration(tx, supplyId);
	return id;
}

/** What editing a purchase needs of it, or undefined unless it is a purchase of this supply. */
export function getPurchase(
	tx: Tx | typeof db,
	supplyId: string,
	eventId: string
):
	| { at: Date; costMinor: number | null; currency: string | null; documentId: string | null }
	| undefined {
	return tx
		.select({
			at: schema.supplyEvents.at,
			costMinor: schema.supplyEvents.costMinor,
			currency: schema.supplyEvents.currency,
			documentId: schema.supplyEvents.documentId
		})
		.from(schema.supplyEvents)
		.where(
			and(
				eq(schema.supplyEvents.id, eventId),
				eq(schema.supplyEvents.supplyId, supplyId),
				eq(schema.supplyEvents.type, 'purchase')
			)
		)
		.get();
}

/**
 * Change the details of a logged purchase. Its date, quantity and pets stay,
 * and so does the supply: none of these fields count toward the stock.
 */
export function updatePurchase(
	tx: Tx,
	eventId: string,
	p: PurchaseStore & {
		costMinor: number | null;
		/** Stored only with a cost. */
		currency: string;
		note: string | null;
		/** A receipt being added; null leaves the purchase's receipt alone. */
		receipt: { documentId: string; companionId: string } | null;
	}
): void {
	tx.update(schema.supplyEvents)
		.set({
			merchant: p.merchant,
			productRef: p.productRef,
			costMinor: p.costMinor,
			currency: p.costMinor === null ? null : p.currency,
			note: p.note,
			...(p.receipt ?? {})
		})
		.where(eq(schema.supplyEvents.id, eventId))
		.run();
}

function editableFields(input: SupplyInput, kind: SupplyKind) {
	const counted = kind === 'counted';
	return {
		name: input.name,
		category: input.category,
		unit: counted ? input.unit : null,
		lowStockAt: counted ? input.lowStockAt : null,
		lastsDays: counted ? null : input.lastsDays,
		expiresOn: input.expiresOn,
		alertsEnabled: input.alertsEnabled,
		runOutLeadDays: input.runOutLeadDays,
		expiryLeadDays: input.expiryLeadDays,
		notes: input.notes
	};
}

function linkCompanions(tx: Tx, supplyId: string, companionIds: string[]) {
	if (companionIds.length === 0) return;
	tx.insert(schema.supplyCompanions)
		.values(companionIds.map((companionId) => ({ supplyId, companionId })))
		.run();
}

/** What the create form adds to the first purchase. */
export interface FirstPurchaseExtras extends PurchaseStore {
	costMinor: number | null;
	/** A document row already inserted in the same transaction. */
	documentId: string | null;
	/** The pet the receipt is filed under; set only with a receipt. */
	companionId: string | null;
}

/**
 * The first purchase's date, or null when there is none: a counted supply's
 * starting quantity above 0 (bought on `firstPurchaseDate`, today when
 * blank), or a duration supply's first purchase date.
 */
export function firstPurchaseDateOf(input: SupplyInput, today: string): string | null {
	if (input.kind === 'counted')
		return input.startingQuantity ? (input.firstPurchaseDate ?? today) : null;
	return input.firstPurchaseDate;
}

/**
 * Insert a supply linked to `companionIds` in the caller's transaction (so a
 * receipt row can share it). A counted supply starts at 0; its starting
 * quantity, or a duration supply's first purchase date, is written as a
 * purchase so history starts with it, carrying `extras` when given.
 */
export function insertSupply(
	tx: Tx,
	input: SupplyInput,
	companionIds: string[],
	actorId: string,
	currency: string,
	extras: FirstPurchaseExtras | null = null,
	now: Date = new Date()
): string {
	const id = generateId(15);
	const counted = input.kind === 'counted';
	const firstDate = firstPurchaseDateOf(input, localDateISO(now));
	tx.insert(schema.supplies)
		.values({
			id,
			kind: input.kind,
			...editableFields(input, input.kind),
			quantity: counted ? 0 : null,
			createdBy: actorId
		})
		.run();
	linkCompanions(tx, id, companionIds);
	if (firstDate) {
		logPurchase(
			tx,
			id,
			{
				date: firstDate,
				quantity: counted ? input.startingQuantity : input.firstPurchaseUnits,
				addsToStock: false,
				costMinor: extras?.costMinor ?? null,
				currency,
				expiresOn: null,
				documentId: extras?.documentId ?? null,
				companionId: extras?.companionId ?? null,
				note: null,
				merchant: extras?.merchant ?? null,
				productRef: extras?.productRef ?? null
			},
			actorId,
			now
		);
	}
	return id;
}

/** insertSupply in its own transaction, with no purchase details. */
export async function createSupply(
	input: SupplyInput,
	companionIds: string[],
	actorId: string
): Promise<string> {
	const { currency } = await getAppSettings();
	return db.transaction((tx) => insertSupply(tx, input, companionIds, actorId, currency), {
		behavior: 'immediate'
	});
}

/**
 * Edit a supply's details and replace its companions. The kind never
 * changes (false when the input's kind differs, or the supply is gone), and
 * the quantity and starting-stock fields are left alone. A duration
 * supply replays its stock window from its purchases, and gets a fresh stock
 * version when that window or `lasts_days` changed (the run-out moved).
 * Medications of a pet taken off the supply are unlinked from it.
 */
export async function updateSupply(
	id: string,
	input: SupplyInput,
	companionIds: string[]
): Promise<boolean> {
	return db.transaction(
		(tx) => {
			const existing = tx
				.select({
					kind: schema.supplies.kind,
					lastsDays: schema.supplies.lastsDays,
					stockedOn: schema.supplies.stockedOn,
					stockedUnits: schema.supplies.stockedUnits
				})
				.from(schema.supplies)
				.where(eq(schema.supplies.id, id))
				.get();
			if (!existing || existing.kind !== input.kind) return false;
			tx.update(schema.supplies)
				.set(editableFields(input, existing.kind))
				.where(eq(schema.supplies.id, id))
				.run();
			if (existing.kind === 'duration') {
				restockDuration(tx, id);
				const now = tx
					.select({
						lastsDays: schema.supplies.lastsDays,
						stockedOn: schema.supplies.stockedOn,
						stockedUnits: schema.supplies.stockedUnits
					})
					.from(schema.supplies)
					.where(eq(schema.supplies.id, id))
					.get();
				if (
					now &&
					(now.lastsDays !== existing.lastsDays ||
						now.stockedOn !== existing.stockedOn ||
						now.stockedUnits !== existing.stockedUnits)
				)
					tx.update(schema.supplies)
						.set({ stockVersion: generateId(15) })
						.where(eq(schema.supplies.id, id))
						.run();
			}
			tx.delete(schema.supplyCompanions).where(eq(schema.supplyCompanions.supplyId, id)).run();
			linkCompanions(tx, id, companionIds);
			// A pet no longer linked stops drawing from the supply.
			tx.update(schema.medications)
				.set({ supplyId: null })
				.where(
					and(
						eq(schema.medications.supplyId, id),
						notInArray(schema.medications.companionId, companionIds)
					)
				)
				.run();
			return true;
		},
		{ behavior: 'immediate' }
	);
}

/**
 * Turn each of a supply's purchases that cost something into an expense, so
 * what was paid outlives the supply. Expenses have no field for a product
 * reference, so it goes first in the note, even past the note's length limit.
 */
function keepPurchaseCosts(
	tx: Tx,
	supply: { id: string; name: string; category: ExpenseCategory },
	locale: Locale
) {
	const purchases = tx
		.select()
		.from(schema.supplyEvents)
		.where(
			and(
				eq(schema.supplyEvents.supplyId, supply.id),
				eq(schema.supplyEvents.type, 'purchase'),
				gt(schema.supplyEvents.costMinor, 0)
			)
		)
		.all();
	for (const p of purchases) {
		const recorded = tx
			.select({ id: schema.supplyPurchaseCompanions.companionId })
			.from(schema.supplyPurchaseCompanions)
			.where(eq(schema.supplyPurchaseCompanions.eventId, p.id))
			.all()
			.map((r) => r.id);
		const reference =
			p.productRef && t(locale, 'page.supplies.productRefNote', { ref: p.productRef });
		insertExpense(
			tx,
			{
				title: supply.name,
				merchant: p.merchant,
				spentOn: localDateISO(p.at),
				lines: [{ category: supply.category, amountMinor: p.costMinor! }],
				companionIds: recorded.length > 0 ? recorded : linkedCompanionIds(tx, supply.id),
				note: reference ? [reference, p.note].filter(Boolean).join('\n') : p.note
			},
			{
				// logPurchase stores a currency with every cost.
				currency: p.currency!,
				createdBy: p.createdBy,
				documentId: p.documentId,
				healthEventId: null
			}
		);
	}
}

/**
 * Delete a supply with its links and history, keeping what was paid as
 * expenses. Linked medications keep going without one.
 */
export async function deleteSupply(id: string, locale: Locale): Promise<boolean> {
	return db.transaction(
		(tx) => {
			const supply = tx
				.select({
					id: schema.supplies.id,
					name: schema.supplies.name,
					category: schema.supplies.category
				})
				.from(schema.supplies)
				.where(eq(schema.supplies.id, id))
				.get();
			if (!supply) return false;
			keepPurchaseCosts(tx, supply, locale);
			tx.delete(schema.supplies).where(eq(schema.supplies.id, id)).run();
			return true;
		},
		{ behavior: 'immediate' }
	);
}

/**
 * Set a counted supply's quantity to what is really there. The same value
 * writes nothing and keeps the stock version.
 */
export async function correctCount(
	supplyId: string,
	actual: number,
	actorId: string,
	note: string | null
): Promise<'corrected' | 'unchanged' | 'notFound'> {
	return db.transaction(
		(tx) => {
			const supply = tx
				.select({ kind: schema.supplies.kind, quantity: schema.supplies.quantity })
				.from(schema.supplies)
				.where(eq(schema.supplies.id, supplyId))
				.get();
			if (!supply || supply.kind !== 'counted') return 'notFound';
			const current = roundQuantity(supply.quantity ?? 0);
			const target = roundQuantity(actual);
			if (target === current) return 'unchanged';
			tx.insert(schema.supplyEvents)
				.values({
					id: generateId(15),
					supplyId,
					type: 'correction',
					at: new Date(),
					quantityDelta: roundQuantity(target - current),
					note,
					createdBy: actorId
				})
				.run();
			tx.update(schema.supplies)
				.set({ quantity: target, stockVersion: generateId(15) })
				.where(eq(schema.supplies.id, supplyId))
				.run();
			return 'corrected';
		},
		{ behavior: 'immediate' }
	);
}

/**
 * Delete a purchase or correction from a supply's history, reversing its
 * applied delta (clamped at 0). A duration supply's `stocked_on` and
 * `stocked_units` fall back to the replayed stock window of the remaining
 * purchases. Use events are refused: remove the dose instead.
 */
export async function deleteSupplyEvent(supplyId: string, eventId: string): Promise<boolean> {
	return db.transaction(
		(tx) => {
			const event = tx
				.select({
					type: schema.supplyEvents.type,
					quantityDelta: schema.supplyEvents.quantityDelta
				})
				.from(schema.supplyEvents)
				.where(and(eq(schema.supplyEvents.id, eventId), eq(schema.supplyEvents.supplyId, supplyId)))
				.get();
			if (!event || event.type === 'use') return false;
			tx.delete(schema.supplyEvents).where(eq(schema.supplyEvents.id, eventId)).run();
			const supply = tx
				.select({ kind: schema.supplies.kind })
				.from(schema.supplies)
				.where(eq(schema.supplies.id, supplyId))
				.get();
			if (supply?.kind === 'counted') reverseDelta(tx, supplyId, event.quantityDelta);
			if (supply?.kind === 'duration') restockDuration(tx, supplyId);
			tx.update(schema.supplies)
				.set({ stockVersion: generateId(15) })
				.where(eq(schema.supplies.id, supplyId))
				.run();
			return true;
		},
		{ behavior: 'immediate' }
	);
}

/** The supply row, or undefined unless it is linked to this companion. */
export async function getSupplyForCompanion(companionId: string, id: string) {
	const [row] = await db
		.select(getTableColumns(schema.supplies))
		.from(schema.supplies)
		.innerJoin(
			schema.supplyCompanions,
			and(
				eq(schema.supplyCompanions.supplyId, schema.supplies.id),
				eq(schema.supplyCompanions.companionId, companionId)
			)
		)
		.where(eq(schema.supplies.id, id))
		.limit(1);
	return row;
}

/** Whether any supply is linked to this companion. */
export async function companionHasSupplies(companionId: string): Promise<boolean> {
	const [row] = await db
		.select({ id: schema.supplyCompanions.supplyId })
		.from(schema.supplyCompanions)
		.where(eq(schema.supplyCompanions.companionId, companionId))
		.limit(1);
	return row !== undefined;
}

/** Counted supplies linked to this companion, by name: what a medication can draw from. */
export async function listCountedSupplyOptions(
	companionId: string
): Promise<MedicationSupplyOption[]> {
	return db
		.select({ id: schema.supplies.id, name: schema.supplies.name, unit: schema.supplies.unit })
		.from(schema.supplies)
		.innerJoin(
			schema.supplyCompanions,
			and(
				eq(schema.supplyCompanions.supplyId, schema.supplies.id),
				eq(schema.supplyCompanions.companionId, companionId)
			)
		)
		.where(eq(schema.supplies.kind, 'counted'))
		.orderBy(asc(schema.supplies.name), asc(schema.supplies.id));
}

export type SupplyMedication = {
	id: string;
	name: string;
	companionId: string;
	companionName: string;
	endedOn: string | null;
	active: boolean;
};

/** The medications drawing from a supply, with each one's pet: active first, then by name. */
export async function listSupplyMedications(
	supplyId: string,
	today: string
): Promise<SupplyMedication[]> {
	const rows = await db
		.select({
			id: schema.medications.id,
			name: schema.medications.name,
			companionId: schema.medications.companionId,
			companionName: schema.companions.name,
			endedOn: schema.medications.endedOn
		})
		.from(schema.medications)
		.innerJoin(schema.companions, eq(schema.companions.id, schema.medications.companionId))
		.where(eq(schema.medications.supplyId, supplyId))
		.orderBy(asc(schema.medications.name), asc(schema.companions.name), asc(schema.medications.id));
	return rows
		.map((r) => ({ ...r, active: isMedicationActive(r.endedOn, today) }))
		.sort((a, b) => Number(b.active) - Number(a.active));
}

/**
 * A supply's history, newest first (insertion order breaks ties within a
 * second), with the pet of each use, who logged it and the receipt link.
 */
export async function listSupplyEvents(
	supplyId: string,
	limit: number
): Promise<SupplyEventView[]> {
	const rows = await db
		.select({
			id: schema.supplyEvents.id,
			type: schema.supplyEvents.type,
			at: schema.supplyEvents.at,
			quantityDelta: schema.supplyEvents.quantityDelta,
			costMinor: schema.supplyEvents.costMinor,
			currency: schema.supplyEvents.currency,
			note: schema.supplyEvents.note,
			merchant: schema.supplyEvents.merchant,
			productRef: schema.supplyEvents.productRef,
			addsToStock: schema.supplyEvents.addsToStock,
			companionName: schema.companions.name,
			createdBy: schema.users.displayName,
			docCompanionId: schema.documents.companionId,
			docFilename: schema.documents.filename,
			docTitle: schema.documents.title
		})
		.from(schema.supplyEvents)
		.leftJoin(schema.companions, eq(schema.companions.id, schema.supplyEvents.companionId))
		.leftJoin(schema.users, eq(schema.users.id, schema.supplyEvents.createdBy))
		.leftJoin(schema.documents, eq(schema.documents.id, schema.supplyEvents.documentId))
		.where(eq(schema.supplyEvents.supplyId, supplyId))
		.orderBy(desc(schema.supplyEvents.at), desc(sql`${schema.supplyEvents}.rowid`))
		.limit(limit);
	return rows.map(({ docCompanionId, docFilename, docTitle, companionName, ...r }) => ({
		...r,
		// Only a use names its pet; a purchase's pet is where the receipt went.
		companionName: r.type === 'use' ? companionName : null,
		receipt:
			docCompanionId && docFilename
				? { url: `/api/documents/${docCompanionId}/${docFilename}`, title: docTitle ?? '' }
				: null
	}));
}

export type SupplyState = SupplySummary & {
	stockVersion: string;
	runOutLeads: number[];
	expiryLeads: number[];
	runOutAlerted: string | null;
	lowAlerted: string | null;
	expiryAlerted: string | null;
};

/** The display fields of a state, without the warning bookkeeping. */
export function toSupplySummary(s: SupplyState): SupplySummary {
	return {
		id: s.id,
		name: s.name,
		kind: s.kind,
		unit: s.unit,
		quantity: s.quantity,
		lastsDays: s.lastsDays,
		stockedOn: s.stockedOn,
		expiresOn: s.expiresOn,
		alertsEnabled: s.alertsEnabled,
		lowStockAt: s.lowStockAt,
		runOutOn: s.runOutOn,
		daysLeft: s.daysLeft,
		unitsLeft: s.unitsLeft,
		runningLow: s.runningLow,
		expiring: s.expiring,
		expired: s.expired,
		companions: s.companions
	};
}

/**
 * Supplies with their run-out projection and attention flags as of `today`,
 * ordered by name. Filters: linked to `companionId`; `alertsOnly` keeps
 * supplies with warnings on; `activeOnly` keeps supplies with at least one
 * active pet; `supplyId` loads one. `companions` always lists every linked
 * pet, by name. Daily use counts each open recurring reminder series once
 * (`seriesId ?? id`) for active medications drawing from the supply.
 */
export async function loadSupplyStates(opts: {
	companionId?: string;
	supplyId?: string;
	today: string;
	alertsOnly?: boolean;
	activeOnly?: boolean;
}): Promise<SupplyState[]> {
	const linked = (companionCondition?: ReturnType<typeof eq>) =>
		exists(
			db
				.select({ one: sql`1` })
				.from(schema.supplyCompanions)
				.innerJoin(schema.companions, eq(schema.companions.id, schema.supplyCompanions.companionId))
				.where(and(eq(schema.supplyCompanions.supplyId, schema.supplies.id), companionCondition))
		);
	const rows = await db
		.select()
		.from(schema.supplies)
		.where(
			and(
				opts.supplyId ? eq(schema.supplies.id, opts.supplyId) : undefined,
				opts.companionId
					? linked(eq(schema.supplyCompanions.companionId, opts.companionId))
					: undefined,
				opts.alertsOnly ? eq(schema.supplies.alertsEnabled, true) : undefined,
				opts.activeOnly ? linked(eq(schema.companions.isActive, true)) : undefined
			)
		)
		.orderBy(asc(schema.supplies.name), asc(schema.supplies.id));
	if (rows.length === 0) return [];
	const ids = rows.map((r) => r.id);

	const links = await db
		.select({
			supplyId: schema.supplyCompanions.supplyId,
			id: schema.companions.id,
			name: schema.companions.name,
			isActive: schema.companions.isActive
		})
		.from(schema.supplyCompanions)
		.innerJoin(schema.companions, eq(schema.companions.id, schema.supplyCompanions.companionId))
		.where(inArray(schema.supplyCompanions.supplyId, ids))
		.orderBy(asc(schema.companions.name), asc(schema.companions.id));
	const companionsBy = new Map<string, SupplySummary['companions']>();
	for (const { supplyId, ...c } of links) {
		const list = companionsBy.get(supplyId) ?? [];
		list.push(c);
		companionsBy.set(supplyId, list);
	}

	const series = await db
		.select({
			supplyId: schema.medications.supplyId,
			doseUnits: schema.medications.doseUnits,
			reminderId: schema.reminders.id,
			seriesId: schema.reminders.seriesId,
			unit: schema.reminders.recurrenceUnit,
			interval: schema.reminders.recurrenceInterval
		})
		.from(schema.reminders)
		.innerJoin(schema.medications, eq(schema.medications.id, schema.reminders.medicationId))
		.where(
			and(
				inArray(schema.medications.supplyId, ids),
				medicationActiveSql(opts.today),
				isNull(schema.reminders.completedAt),
				eq(schema.reminders.isRecurring, true)
			)
		);
	const seriesBy = new Map<string, Map<string, Parameters<typeof dailyUse>[0][number]>>();
	for (const r of series) {
		if (!r.supplyId || !r.unit) continue;
		const bySeries = seriesBy.get(r.supplyId) ?? new Map();
		bySeries.set(r.seriesId ?? r.reminderId, {
			doseUnits: r.doseUnits,
			unit: r.unit,
			interval: r.interval ?? 1
		});
		seriesBy.set(r.supplyId, bySeries);
	}

	return rows.map((r) => {
		const use = dailyUse([...(seriesBy.get(r.id)?.values() ?? [])]);
		const projection = projectRunOut(r, use, opts.today);
		const runOutLeads = parseLeadDays(r.runOutLeadDays);
		const expiryLeads = parseLeadDays(r.expiryLeadDays);
		const base = {
			id: r.id,
			name: r.name,
			kind: r.kind,
			unit: r.unit,
			quantity: r.quantity,
			lastsDays: r.lastsDays,
			stockedOn: r.stockedOn,
			expiresOn: r.expiresOn,
			alertsEnabled: r.alertsEnabled,
			lowStockAt: r.lowStockAt,
			runOutOn: projection?.runOutOn ?? null,
			daysLeft: projection?.daysLeft ?? null,
			unitsLeft:
				projection && r.kind === 'duration' && r.lastsDays
					? Math.ceil(projection.daysLeft / r.lastsDays)
					: null
		};
		return {
			...base,
			...supplyAttention(base, runOutLeads, expiryLeads, opts.today),
			companions: companionsBy.get(r.id) ?? [],
			stockVersion: r.stockVersion,
			runOutLeads,
			expiryLeads,
			runOutAlerted: r.runOutAlerted,
			lowAlerted: r.lowAlerted,
			expiryAlerted: r.expiryAlerted
		};
	});
}

const LEAD_ERROR_KEYS = {
	invalid: 'error.invalidLeadDays',
	tooMany: 'error.tooManyLeadDays',
	tooLong: 'error.leadDaysTooLong'
} as const satisfies Record<string, MessageKey>;

/** A count from 0 to MAX_SUPPLY_QUANTITY, as a decimal (`.` or `,`); null when blank. */
export function parseAmount(raw: unknown): number | null | 'invalid' | 'tooLarge' {
	const text = String(raw ?? '').trim();
	if (!text) return null;
	if (!/^(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(text)) return 'invalid';
	const n = Number(text.replace(',', '.'));
	if (!Number.isFinite(n)) return 'invalid';
	return n > MAX_SUPPLY_QUANTITY ? 'tooLarge' : n;
}

/** Units on a duration purchase: blank is 1, otherwise a whole number up to the cap. */
export function parseUnits(raw: unknown): number | 'invalid' {
	const text = String(raw ?? '').trim();
	if (text === '') return 1;
	if (!/^\d+$/.test(text)) return 'invalid';
	const n = Number(text);
	return n >= 1 && n <= MAX_PURCHASE_UNITS ? n : 'invalid';
}

/**
 * Parse the add/edit supply form. Fields:
 * - `name` (required, max 200), `kind` (`counted` | `duration`; edit forms
 *   post the existing kind as a hidden field, since `updateSupply` refuses a
 *   different one), `category` (an expense category, blank means `other`),
 *   `notes`, `expiresOn` (YYYY-MM-DD, optional).
 * - Counted: `unit` (max 50), `startingQuantity` (create only), `lowStockAt`;
 *   both decimals from 0 to MAX_SUPPLY_QUANTITY with `.` or `,`, blank for none.
 * - Duration: `lastsDays` (1-365, required); `firstPurchaseUnits` (create
 *   only, whole number 1 to MAX_PURCHASE_UNITS, blank means 1).
 * - `firstPurchaseDate` (create only, optional, not in the future): duration,
 *   the first purchase; counted, when the starting stock was bought.
 * - `alertsEnabled`: checkbox, any value means on.
 * - `runOutLeadDays`, `expiryLeadDays`: the comma-joined text LeadDaysPicker
 *   posts; blank (every chip cleared) turns that warning off.
 * - `companionIds`: repeated, at least one.
 * Fields of the other kind are ignored.
 */
export function parseSupplyForm(
	data: FormData,
	today: string = localDateISO()
):
	| { ok: true; value: SupplyInput; companionIds: string[] }
	| { ok: false; error: MessageKey; vars?: Record<string, number> } {
	const text = (key: string) => String(data.get(key) ?? '').trim();
	const name = text('name');
	const kind = text('kind');
	const unit = text('unit');
	const notes = text('notes');
	const expiresOn = text('expiresOn');
	const companionIds = parseIdArray(data.getAll('companionIds'));

	if (!name) return { ok: false, error: 'error.nameRequired' };
	if (exceedsLen(name, MAX_SUPPLY_NAME_LEN)) return { ok: false, error: 'error.supplyNameTooLong' };
	if (kind !== 'counted' && kind !== 'duration')
		return { ok: false, error: 'error.invalidSupplyKind' };
	const category = EXPENSE_CATEGORIES.find((c) => c === (text('category') || 'other'));
	if (!category) return { ok: false, error: 'error.invalidCategory' };
	if (exceedsLen(notes, MAX_NOTE_LEN)) return { ok: false, error: 'error.supplyNotesTooLong' };
	if (expiresOn && !isValidDate(expiresOn)) return { ok: false, error: 'error.invalidDate' };

	let startingQuantity: number | null = null;
	let lowStockAt: number | null = null;
	let lastsDays: number | null = null;
	let firstPurchaseUnits: number | null = null;
	if (kind === 'counted') {
		if (exceedsLen(unit, MAX_SUPPLY_UNIT_LEN))
			return { ok: false, error: 'error.supplyUnitTooLong' };
		const start = parseAmount(data.get('startingQuantity'));
		const low = parseAmount(data.get('lowStockAt'));
		if (start === 'invalid' || low === 'invalid')
			return { ok: false, error: 'error.invalidQuantity' };
		if (start === 'tooLarge' || low === 'tooLarge')
			return { ok: false, error: 'error.quantityTooLarge', vars: { max: MAX_SUPPLY_QUANTITY } };
		startingQuantity = start;
		lowStockAt = low;
	} else {
		const lasts = text('lastsDays');
		if (!/^\d+$/.test(lasts) || Number(lasts) < 1 || Number(lasts) > MAX_LASTS_DAYS)
			return { ok: false, error: 'error.invalidLastsDays' };
		lastsDays = Number(lasts);
		const units = parseUnits(data.get('firstPurchaseUnits'));
		if (units === 'invalid')
			return { ok: false, error: 'error.invalidPurchaseUnits', vars: { max: MAX_PURCHASE_UNITS } };
		firstPurchaseUnits = units;
	}
	// Create only: when the starting stock was bought (counted: today when blank).
	const first = text('firstPurchaseDate');
	if (first && !isValidDate(first)) return { ok: false, error: 'error.invalidDate' };
	if (first > today) return { ok: false, error: 'error.purchaseInFuture' };
	const firstPurchaseDate = first || null;

	const runOut = validateLeadDays(text('runOutLeadDays'), null);
	if (!runOut.ok) return { ok: false, error: LEAD_ERROR_KEYS[runOut.reason] };
	const expiry = validateLeadDays(text('expiryLeadDays'), null);
	if (!expiry.ok) return { ok: false, error: LEAD_ERROR_KEYS[expiry.reason] };

	if (companionIds.length === 0) return { ok: false, error: 'error.noCompanionsSelected' };

	return {
		ok: true,
		value: {
			name,
			kind,
			category,
			unit: kind === 'counted' ? unit || null : null,
			startingQuantity,
			firstPurchaseDate,
			firstPurchaseUnits,
			lastsDays,
			expiresOn: expiresOn || null,
			alertsEnabled: data.has('alertsEnabled'),
			runOutLeadDays: runOut.value,
			expiryLeadDays: expiry.value,
			lowStockAt,
			notes: notes || null
		},
		companionIds
	};
}
