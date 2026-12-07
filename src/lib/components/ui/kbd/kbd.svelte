<script lang="ts">
	import { cn } from '#lib/utils.js';

	interface Props {
		class?: string;
		children?: any;
		[key: string]: any;
	}

	let { class: className, children, ...restProps }: Props = $props();
</script>

<kbd
	class={cn(
		'inline-flex h-5 min-w-5 items-center justify-center rounded border border-border bg-muted px-1.5 font-mono text-[10px] text-muted-foreground',
		className
	)}
	{...restProps}
>
	{@render children?.()}
</kbd>
