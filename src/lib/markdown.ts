import { markdown } from '#lib/markdown-parser.js';
import { MAX_JOURNAL_BODY_LEN } from '#lib/textLimits.js';

export function renderMarkdown(text: string): string {
	// Parsing time grows much faster than length, and this runs on the server.
	// Every form has a limit; this covers text stored before it had one.
	if (text.length > MAX_JOURNAL_BODY_LEN)
		return `<p>${markdown.escape(text).replace(/\n/g, '<br>\n')}</p>\n`;
	return markdown.render(text);
}
