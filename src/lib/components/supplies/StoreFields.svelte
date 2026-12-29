<script lang="ts">
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { t, getLocale } from '#lib/i18n/index.js';
	import { MAX_MERCHANT_LEN } from '#lib/spending.js';
	import { MAX_PRODUCT_REF_LEN } from '#lib/supplies.js';

	// Where a purchase came from: its store and that store's product reference,
	// as two cells of the parent's grid. `merchant` and `productRef` are starting
	// values, so pass ones that don't change when the page refreshes.
	let {
		idPrefix,
		merchants,
		merchant,
		productRef
	}: {
		idPrefix: string;
		/** Earlier stores, offered as suggestions. */
		merchants: string[];
		merchant: string;
		productRef: string;
	} = $props();
	const locale = getLocale();
</script>

<div class="space-y-1.5">
	<Label for="{idPrefix}-merchant">{t(locale, 'page.supplies.labelMerchant')}</Label>
	<datalist id="{idPrefix}-merchants">
		{#each merchants as name (name)}<option value={name}></option>{/each}
	</datalist>
	<Input
		id="{idPrefix}-merchant"
		name="merchant"
		type="text"
		autocomplete="off"
		list="{idPrefix}-merchants"
		maxlength={MAX_MERCHANT_LEN}
		value={merchant}
	/>
</div>
<div class="space-y-1.5">
	<Label for="{idPrefix}-productRef">{t(locale, 'page.supplies.labelProductRef')}</Label>
	<Input
		id="{idPrefix}-productRef"
		name="productRef"
		type="text"
		autocomplete="off"
		maxlength={MAX_PRODUCT_REF_LEN}
		value={productRef}
	/>
</div>
