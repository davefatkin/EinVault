<script lang="ts">
	import { Card, CardHeader, CardTitle, CardContent } from '#lib/components/ui/card/index.js';
	import { Button } from '#lib/components/ui/button/index.js';

	let {
		title,
		description,
		actionLabel,
		href
	}: { title: string; description: string; actionLabel: string; href: string } = $props();
</script>

<Card>
	<CardHeader>
		<CardTitle>{title}</CardTitle>
	</CardHeader>
	<CardContent class="flex items-center justify-between gap-4">
		<p class="text-sm text-muted-foreground">{description}</p>
		<Button {href} variant="outline" size="sm">{actionLabel}</Button>
	</CardContent>
</Card>
