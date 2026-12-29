import { fail, redirect, type Action, type ActionFailure, type RequestEvent } from '@sveltejs/kit';
import { t, type MessageKey } from '#lib/i18n/index.js';
import { getAppSettings } from '#lib/server/app-settings.js';
import { ownerOnly } from '#lib/server/medication-actions.js';
import {
	firstPurchaseDateOf,
	getSupplyForCompanion,
	insertSupply,
	loadSupplyStates,
	logPurchase,
	parseAmount,
	parsePurchaseStore,
	parseUnits,
	parseSupplyForm
} from '#lib/server/supplies.js';
import {
	commitWithReceipt,
	hasReceipt,
	insertReceipt,
	receiptTitle,
	stageReceipt
} from '#lib/server/receipts.js';
import { companionOptions, companionsError, homeCompanion } from '#lib/server/companion-options.js';
import { exceedsLen, isValidDate } from '#lib/server/validation.js';
import { localDateISO } from '#lib/date.js';
import { parseMoney } from '#lib/money.js';
import { parseLeadDays } from '#lib/reminderLeadTimes.js';
import { MAX_NOTE_LEN } from '#lib/textLimits.js';
import { MAX_PURCHASE_UNITS, MAX_SUPPLY_QUANTITY, type SupplyFormValues } from '#lib/supplies.js';

type Locals = RequestEvent['locals'];
type Failure = ActionFailure<{ error: string }>;

/**
 * Supply pages only: ownerOnly (role, known and active companion) plus the
 * supply being linked to the route's companion. Actions run before load, so
 * every supply action starts here.
 */
export async function supplyOwnerOnly(
	locals: Locals,
	companionId: string,
	supplyId: string
): Promise<Failure | null> {
	const denied = await ownerOnly(locals, companionId);
	if (denied) return denied;
	if (!supplyId || !(await getSupplyForCompanion(companionId, supplyId)))
		return fail(404, { error: t(locals.locale, 'error.supplyNotFound') });
	return null;
}

/** What was typed, so a failed save re-renders the form with it. */
export function supplyFormValues(data: FormData): SupplyFormValues {
	const field = (name: string) => String(data.get(name) ?? '');
	return {
		name: field('name'),
		kind: field('kind'),
		category: field('category'),
		unit: field('unit'),
		startingQuantity: field('startingQuantity'),
		firstPurchaseUnits: field('firstPurchaseUnits'),
		lastsDays: field('lastsDays'),
		firstPurchaseDate: field('firstPurchaseDate'),
		cost: field('cost'),
		merchant: field('merchant'),
		productRef: field('productRef'),
		expiresOn: field('expiresOn'),
		alertsEnabled: data.has('alertsEnabled'),
		runOutLeadDays: parseLeadDays(field('runOutLeadDays') || null),
		expiryLeadDays: parseLeadDays(field('expiryLeadDays') || null),
		lowStockAt: field('lowStockAt'),
		notes: field('notes'),
		companionIds: data.getAll('companionIds').map(String)
	};
}

/**
 * New supply. On top of the supply form, an optional `cost`, `merchant`,
 * `productRef` and receipt (`receipt` file or `paperlessId`) go on the first
 * purchase, which needs a starting quantity (counted) or first purchase date
 * (duration). The receipt is filed under the pet the supply opens on, a linked
 * active pet.
 */
export const createAction: Action<{ companionId: string }> = async ({
	request,
	params,
	locals
}) => {
	const denied = await ownerOnly(locals, params.companionId);
	if (denied) return denied;
	const locale = locals.locale;
	const data = await request.formData();
	const values = supplyFormValues(data);
	const bad = (key: MessageKey, vars?: Record<string, string | number>) =>
		fail(400, { error: t(locale, key, vars), values });

	const today = localDateISO();
	const parsed = parseSupplyForm(data, today);
	if (!parsed.ok) return bad(parsed.error, parsed.vars);
	const options = await companionOptions();
	const refused = companionsError(parsed.companionIds, options, 'error.supplyNeedsActivePet');
	if (refused) return fail(400, { error: t(locale, refused), values });
	const { currency } = await getAppSettings();
	const cost = parseMoney(String(data.get('cost') ?? '').trim(), currency);
	if (cost === 'invalid') return bad('error.invalidCost');
	const bought = parsePurchaseStore(data);
	if (!bought.ok) return bad(bought.error, bought.vars);
	const { merchant, productRef } = bought.value;
	const date = firstPurchaseDateOf(parsed.value, today);
	// Without a first purchase there is nowhere to keep any of these.
	const details = cost !== null || merchant !== null || productRef !== null || hasReceipt(data);
	if (details && !date)
		return bad(
			parsed.value.kind === 'counted' ? 'error.purchaseNeedsStock' : 'error.purchaseNeedsDate'
		);

	const home = homeCompanion(params.companionId, parsed.companionIds, options);
	const staged = await stageReceipt(data, home, locale, 'error.purchaseFailed');
	if ('error' in staged) return fail(staged.status, { error: staged.error, values });
	const { receipt } = staged;

	// Resolved once, so the receipt and the purchase share the date.
	const input = { ...parsed.value, firstPurchaseDate: date };
	const result = await commitWithReceipt(
		receipt,
		locale,
		'error.supplySaveFailed',
		{ values },
		(tx) => {
			let documentId: string | null = null;
			if (receipt) {
				const inserted = insertReceipt(tx, receipt, {
					title: receiptTitle(locale, parsed.value.name),
					date: date!,
					uploadedBy: locals.user!.id
				});
				if (inserted === 'capReached') return 'capReached';
				documentId = inserted;
			}
			return insertSupply(tx, input, parsed.companionIds, locals.user!.id, currency, {
				costMinor: cost,
				documentId,
				companionId: receipt ? home : null,
				merchant,
				productRef
			});
		}
	);
	if (!result.ok) return result.failure;
	redirect(303, `/${home}/supplies/${result.value}`);
};

/**
 * Log purchase on the supply page. Fields: `date` (not in the future),
 * `quantity` (counted, > 0), `cost`, `merchant`, `productRef`, `expiresOn`,
 * `note`, and an optional receipt: a `receipt` file or a `paperlessId`, filed
 * under `receiptCompanionId` (an active pet the supply is linked to; the
 * route's pet when blank). The receipt object is stored first; its row and the
 * purchase then share one transaction, and a failed one removes the stored
 * object.
 */
export const purchaseAction: Action<{ companionId: string; id: string }> = async ({
	request,
	params,
	locals
}) => {
	const denied = await supplyOwnerOnly(locals, params.companionId, params.id);
	if (denied) return denied;
	const locale = locals.locale;
	const bad = (key: MessageKey, vars?: Record<string, string | number>) =>
		fail(400, { error: t(locale, key, vars) });

	const today = localDateISO();
	const [supply] = await loadSupplyStates({ supplyId: params.id, today });
	if (!supply) return fail(404, { error: t(locale, 'error.supplyNotFound') });

	const data = await request.formData();
	const text = (key: string) => String(data.get(key) ?? '').trim();

	const date = text('date');
	if (!isValidDate(date)) return bad('error.invalidDate');
	if (date > today) return bad('error.purchaseInFuture');
	let quantity: number | null = null;
	if (supply.kind === 'counted') {
		const parsed = parseAmount(data.get('quantity'));
		if (parsed === 'tooLarge') return bad('error.quantityTooLarge', { max: MAX_SUPPLY_QUANTITY });
		if (typeof parsed !== 'number' || !(parsed > 0)) return bad('error.invalidPurchaseQuantity');
		quantity = parsed;
	}
	let addsToStock = false;
	if (supply.kind === 'duration') {
		const units = parseUnits(data.get('units'));
		if (units === 'invalid') return bad('error.invalidPurchaseUnits', { max: MAX_PURCHASE_UNITS });
		quantity = units;
		addsToStock = data.has('addsToStock');
	}
	const { currency } = await getAppSettings();
	const cost = parseMoney(text('cost'), currency);
	if (cost === 'invalid') return bad('error.invalidCost');
	const bought = parsePurchaseStore(data);
	if (!bought.ok) return bad(bought.error, bought.vars);
	const expiresOn = text('expiresOn');
	if (expiresOn && !isValidDate(expiresOn)) return bad('error.invalidDate');
	const note = text('note');
	if (exceedsLen(note, MAX_NOTE_LEN)) return bad('error.noteTooLong', { max: MAX_NOTE_LEN });
	const receiptCompanionId = text('receiptCompanionId') || params.companionId;
	if (!supply.companions.some((c) => c.isActive && c.id === receiptCompanionId))
		return bad('error.companionNotFound');

	const staged = await stageReceipt(data, receiptCompanionId, locale, 'error.purchaseFailed');
	if ('error' in staged) return fail(staged.status, { error: staged.error });
	const { receipt } = staged;

	const result = await commitWithReceipt(receipt, locale, 'error.purchaseFailed', {}, (tx) => {
		let documentId: string | null = null;
		if (receipt) {
			const inserted = insertReceipt(tx, receipt, {
				title: receiptTitle(locale, supply.name),
				date,
				uploadedBy: locals.user!.id
			});
			if (inserted === 'capReached') return 'capReached';
			documentId = inserted;
		}
		logPurchase(
			tx,
			params.id,
			{
				date,
				quantity,
				addsToStock,
				costMinor: cost,
				currency,
				expiresOn: expiresOn || null,
				documentId,
				companionId: receipt ? receiptCompanionId : null,
				note: note || null,
				...bought.value
			},
			locals.user!.id
		);
		return 'logged' as const;
	});
	if (!result.ok) return result.failure;
	return { purchased: true };
};
