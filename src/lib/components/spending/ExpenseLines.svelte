<script lang="ts" module>
	export type ExpenseLineDraft = { id: number; amount: string; category: string };
</script>

<script lang="ts">
	import { tick } from 'svelte';
	import { Plus, Split, X } from '@lucide/svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Select } from '#lib/components/ui/select/index.js';
	import { EXPENSE_CATEGORIES } from '#lib/activityTypes.js';
	import { t, getLocale } from '#lib/i18n/index.js';
	import { expenseCategoryLabel } from '#lib/i18n/labels.js';
	import { formatMoney, sumMoney } from '#lib/money.js';

	// An expense's amounts, posted as `amount` and `category` pairs. One line is
	// the plain form; "Split by category" adds more, with a running total.
	let { lines = $bindable(), currency }: { lines: ExpenseLineDraft[]; currency: string } = $props();
	const locale = getLocale();

	const split = $derived(lines.length > 1);
	const total = $derived.by(() => {
		const sum = sumMoney(
			lines.map((l) => l.amount),
			currency
		);
		return sum === 'invalid' ? '–' : formatMoney(sum, currency, locale);
	});

	async function focusAmount(index: number) {
		await tick();
		document.getElementById(`expense-amount-${index}`)?.focus();
	}
	function add() {
		const id = Math.max(...lines.map((l) => l.id)) + 1;
		lines.push({ id, amount: '', category: '' });
		focusAmount(lines.length - 1);
	}
	function remove(index: number) {
		lines.splice(index, 1);
		focusAmount(Math.min(index, lines.length - 1));
	}
	/** A category goes on one line only, so the other lines don't offer it. */
	const takenElsewhere = (category: string, line: ExpenseLineDraft) =>
		lines.some((l) => l.id !== line.id && l.category === category);
</script>

<div class="space-y-3">
	<ul class="space-y-2">
		{#each lines as line, i (line.id)}
			<li class="flex items-end gap-1.5 sm:gap-2">
				<div class="w-27 shrink-0 space-y-1.5 sm:w-44">
					<Label for="expense-amount-{i}" class={i > 0 ? 'sr-only' : ''}>
						{t(locale, 'page.spending.labelAmount', { currency })}
					</Label>
					<Input
						id="expense-amount-{i}"
						name="amount"
						type="text"
						inputmode="decimal"
						autocomplete="off"
						required
						class="tabular-nums"
						bind:value={line.amount}
					/>
				</div>
				<div class="min-w-0 flex-1 space-y-1.5">
					<Label for="expense-category-{i}" class={i > 0 ? 'sr-only' : ''}>
						{t(locale, 'page.spending.labelCategory')}
					</Label>
					<Select
						id="expense-category-{i}"
						name="category"
						required
						class="h-10 pr-7"
						bind:value={line.category}
					>
						<option value="">{t(locale, 'page.spending.chooseCategory')}</option>
						{#each EXPENSE_CATEGORIES as category (category)}
							<option value={category} disabled={takenElsewhere(category, line)}>
								{expenseCategoryLabel(locale, category)}
							</option>
						{/each}
					</Select>
				</div>
				{#if split}
					<Button
						type="button"
						variant="ghost"
						size="icon"
						class="-mr-1.5 w-8 shrink-0 text-muted-foreground sm:mr-0 sm:w-10"
						aria-label={t(locale, 'page.spending.removeLine')}
						title={t(locale, 'page.spending.removeLine')}
						onclick={() => remove(i)}
					>
						<X class="h-4 w-4" />
					</Button>
				{/if}
			</li>
		{/each}
	</ul>

	<div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
		{#if lines.length < EXPENSE_CATEGORIES.length}
			<Button type="button" variant="soft" size="sm" onclick={add}>
				{#if split}
					<Plus class="h-4 w-4 mr-1.5" />{t(locale, 'page.spending.addLine')}
				{:else}
					<Split class="h-4 w-4 mr-1.5" />{t(locale, 'page.spending.split')}
				{/if}
			</Button>
		{/if}
		{#if split}
			<p class="ml-auto text-sm text-muted-foreground">
				{t(locale, 'page.spending.splitTotal')}
				<span class="ml-1 font-semibold tabular-nums text-foreground" data-testid="split-total">
					{total}
				</span>
			</p>
		{/if}
	</div>
</div>
