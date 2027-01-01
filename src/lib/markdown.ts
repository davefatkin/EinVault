import { markdown } from '#lib/markdown-parser.js';

export function renderMarkdown(text: string): string {
	return markdown.render(text);
}
